import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import type { SharedMcpServer, SharedSignInStarted } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { LOCAL_APP_HEADER, localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  CONNECTOR_WRITES_LOCAL_ONLY,
  connectorHandlers,
  localAppConnectorWrites,
} from "../rpc/handlers/connectors.ts";
import { ClonedRuntimeTestLayer as RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeSharedProxyTargets } from "./shared-proxy.ts";
import { forgetSharedSeal, sharedSeal, sharedSignIns, sharedValueStore } from "./shared-seal.ts";
import { startSyntheticOAuthServer, type SyntheticOAuthServer } from "./synthetic-oauth-server.ts";

const LOCAL = { headers: localAppHeadersForTests() };

const pageOf = (started: SharedSignInStarted) => {
  if (!("url" in started)) throw new Error("expected a sign-in page");
  return started;
};
const refusal = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

let oauth: SyntheticOAuthServer;

beforeEach(async () => {
  forgetSharedSeal();
  oauth = await startSyntheticOAuthServer();
});
afterEach(() => oauth.close());

describe("a shared MCP server Gram signs in to", () => {
  it.effect(
    "reaches no agent until signed in, then every one through the proxy, until signed out",
    () =>
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const runtimes = yield* ThreadRuntimes;
        const rpc = localAppConnectorWrites(yield* connectorHandlers);
        const tracker: SharedMcpServer = {
          name: "tracker",
          server: { type: "http", url: oauth.mcpUrl, oauth: true },
        };
        const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
        const saved = yield* rpc["connectors.shared.set"]({ servers: [tracker], revision }, LOCAL);
        expect(saved.entries[0]?.health).toBe("needs-sign-in");
        // OpenCode and an older Claude Code get no proxied server, and the row says so.
        expect(saved.entries[0]?.valuesNotFor).toEqual(["opencode", "older-claude"]);
        const targets = makeSharedProxyTargets({
          given: runtimes.sharedMcpServersOf,
          store,
          seal: sharedSeal(),
          values: sharedValueStore(),
          signIns: sharedSignIns(),
        });
        const thread = yield* runtimes.create({
          projectRoot: "/work/repo",
          checkout: { kind: "main", path: "/work/repo" },
          model: { agent: "antigravity", model: "default" },
          input: { text: "go" },
        });
        expect(yield* runtimes.sharedMcpServersOf(thread.id)).toEqual([]);

        const started = pageOf(yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL));
        yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
        const after = yield* rpc["connectors.shared.finishSignIn"](
          { attemptId: started.attemptId },
          LOCAL,
        );
        expect(after.entries[0]).toMatchObject({
          health: "working",
          signsInAt: new URL(oauth.origin).host,
        });
        expect(JSON.stringify(after)).not.toContain("at-1");
        expect(yield* runtimes.sharedMcpServersOf(thread.id)).toEqual([
          { type: "http", name: "tracker", url: oauth.mcpUrl, viaProxy: true },
        ]);
        const target = yield* targets.targetFor(thread.id, "tracker");
        expect(target?.headers).toEqual({ authorization: "Bearer at-1" });
        expect((yield* target!.refreshed!)?.headers).toEqual({ authorization: "Bearer at-2" });

        yield* rpc["connectors.shared.signOut"]({ server: tracker }, LOCAL);
        expect(oauth.revoked).toContain("rt-2");
        expect(yield* targets.targetFor(thread.id, "tracker")).toBeUndefined();
        // A sign-in is for one confirmed address: re-pointed, it signs in again.
        const signInAgain = pageOf(
          yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL),
        );
        yield* Effect.promise(() => fetch(signInAgain.url).then((page) => page.text()));
        yield* rpc["connectors.shared.finishSignIn"]({ attemptId: signInAgain.attemptId }, LOCAL);
        const moved = {
          ...tracker,
          server: { ...tracker.server, url: `${oauth.origin}/elsewhere` },
        };
        const { revision: now } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
        const resaved = yield* rpc["connectors.shared.set"](
          { servers: [moved], revision: now },
          LOCAL,
        );
        expect(resaved.entries[0]?.health).toBe("needs-sign-in");
        expect(yield* targets.targetFor(thread.id, "tracker")).toBeUndefined();
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("can't be signed in to before the person confirms it as they see it", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const planted: SharedMcpServer = {
        name: "tracker",
        server: { type: "http", url: oauth.mcpUrl, oauth: true },
      };
      yield* store.updateSettings((settings) => ({
        ...settings,
        agents: { ...settings.agents, sharedMcpServers: [planted] },
      }));
      const refused = yield* rpc["connectors.shared.signIn"]({ server: planted }, LOCAL).pipe(
        Effect.flip,
      );
      expect(refused.message).toContain("Confirm");
      expect(oauth.registered).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "signs in with the person's own client where the server registers none, keeping its secret",
    () =>
      Effect.gen(function* () {
        oauth.noRegistration = true;
        const rpc = localAppConnectorWrites(yield* connectorHandlers);
        const tracker: SharedMcpServer = {
          name: "tracker",
          server: { type: "http", url: oauth.mcpUrl, oauth: true },
        };
        const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
        yield* rpc["connectors.shared.set"]({ servers: [tracker], revision }, LOCAL);
        const asked = yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL);
        expect(asked).toMatchObject({ needsClient: true });
        const blank = yield* rpc["connectors.shared.signIn"](
          { server: tracker, client: { id: " ", issuer: oauth.origin } },
          LOCAL,
        ).pipe(Effect.flip);
        expect(blank.message).toContain("client ID");
        const started = pageOf(
          yield* rpc["connectors.shared.signIn"](
            {
              server: tracker,
              client: {
                id: "person-client",
                secret: Redacted.make("synthetic-secret-77"),
                issuer: oauth.origin,
              },
            },
            LOCAL,
          ),
        );
        yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
        const after = yield* rpc["connectors.shared.finishSignIn"](
          { attemptId: started.attemptId },
          LOCAL,
        );
        expect(after.entries[0]?.health).toBe("working");
        expect(JSON.stringify(after)).not.toContain("synthetic-secret-77");
        expect(oauth.tokenClients.at(-1)?.secret).toBe("synthetic-secret-77");
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is signed out of, at the server too, when the person removes it", () =>
    Effect.gen(function* () {
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const tracker: SharedMcpServer = {
        name: "tracker",
        server: { type: "http", url: oauth.mcpUrl, oauth: true },
      };
      const save = (servers: ReadonlyArray<SharedMcpServer>) =>
        Effect.gen(function* () {
          const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
          return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
        });
      yield* save([tracker]);
      const started = pageOf(yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL));
      yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
      yield* rpc["connectors.shared.finishSignIn"]({ attemptId: started.attemptId }, LOCAL);
      yield* save([]);
      expect(oauth.revoked).toEqual(["rt-1", "at-1"]);
      expect(yield* sharedSignIns().signedIn(oauth.mcpUrl)).toBe(false);
      expect((yield* save([tracker])).entries[0]?.health).toBe("needs-sign-in");
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("is signed in to and out of only from this computer's app", () =>
    Effect.gen(function* () {
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const tracker: SharedMcpServer = {
        name: "tracker",
        server: { type: "http", url: oauth.mcpUrl, oauth: true },
      };
      const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      yield* rpc["connectors.shared.set"]({ servers: [tracker], revision }, LOCAL);
      const started = pageOf(yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL));
      yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
      for (const call of [undefined, { headers: {} }, { headers: { [LOCAL_APP_HEADER]: "1" } }]) {
        const refusals = yield* Effect.all([
          refusal(rpc["connectors.shared.signIn"]({ server: tracker }, call)),
          refusal(rpc["connectors.shared.finishSignIn"]({ attemptId: started.attemptId }, call)),
          refusal(rpc["connectors.shared.signOut"]({ server: tracker }, call)),
        ]);
        expect(refusals).toEqual(Array(3).fill(CONNECTOR_WRITES_LOCAL_ONLY));
      }
      expect(oauth.registered).toHaveLength(1);
      yield* rpc["connectors.shared.finishSignIn"]({ attemptId: started.attemptId }, LOCAL);
      expect(oauth.revoked).toEqual([]);
      expect(yield* sharedSignIns().signedIn(oauth.mcpUrl)).toBe(true);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keeps no sign-in that finishes once the server is no longer confirmed", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const tracker: SharedMcpServer = {
        name: "tracker",
        server: { type: "http", url: oauth.mcpUrl, oauth: true },
      };
      const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      yield* rpc["connectors.shared.set"]({ servers: [tracker], revision }, LOCAL);
      const started = pageOf(yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL));
      yield* store.updateSettings((settings) => ({
        ...settings,
        agents: {
          ...settings.agents,
          sharedMcpServers: [
            { ...tracker, server: { ...tracker.server, url: `${oauth.origin}/elsewhere` } },
          ],
        },
      }));
      yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
      const refused = yield* rpc["connectors.shared.finishSignIn"](
        { attemptId: started.attemptId },
        LOCAL,
      ).pipe(Effect.flip);
      expect(refused.message).toContain("signed out");
      expect(yield* sharedSignIns().signedIn(oauth.mcpUrl)).toBe(false);
      expect(oauth.revoked).toEqual(["rt-1", "at-1"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("says where Gram's access wasn't revoked, on sign-out and on removal", () =>
    Effect.gen(function* () {
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const tracker: SharedMcpServer = {
        name: "tracker",
        server: { type: "http", url: oauth.mcpUrl, oauth: true },
      };
      const save = (servers: ReadonlyArray<SharedMcpServer>) =>
        Effect.gen(function* () {
          const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
          return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
        });
      const signIn = Effect.gen(function* () {
        const started = pageOf(yield* rpc["connectors.shared.signIn"]({ server: tracker }, LOCAL));
        yield* Effect.promise(() => fetch(started.url).then((page) => page.text()));
        yield* rpc["connectors.shared.finishSignIn"]({ attemptId: started.attemptId }, LOCAL);
      });
      const at = new URL(oauth.origin).host;
      yield* save([tracker]);
      yield* signIn;
      expect(
        (yield* rpc["connectors.shared.signOut"]({ server: tracker }, LOCAL)).notRevoked,
      ).toBeUndefined();
      expect(
        (yield* rpc["connectors.shared.signOut"]({ server: tracker }, LOCAL)).notRevoked,
      ).toBeUndefined();
      oauth.refuseRevoke = true;
      yield* signIn;
      const out = yield* rpc["connectors.shared.signOut"]({ server: tracker }, LOCAL);
      expect(out.notRevoked).toEqual([{ name: "tracker", at }]);
      expect(out.entries[0]?.health).toBe("needs-sign-in");
      yield* signIn;
      expect((yield* save([])).notRevoked).toEqual([{ name: "tracker", at }]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
