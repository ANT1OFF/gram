import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SETTINGS, sharedListRevision, type SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { LOCAL_APP_HEADER, localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  CONNECTOR_WRITES_LOCAL_ONLY,
  connectorHandlers,
  localAppConnectorWrites,
} from "../rpc/handlers/connectors.ts";
import { sentSettings } from "../rpc/handlers/settings.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import type { SessionPolicy } from "../runtime/session-policy.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { CHANGED_ELSEWHERE } from "./shared-servers.ts";

const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs" },
};
const LINT: SharedMcpServer = {
  name: "lint",
  server: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
};
const LOCAL = { headers: localAppHeadersForTests() };

/** The connectors RPCs as this computer's app calls them, and a save made from what it read. */
const appRpcs = Effect.gen(function* () {
  const rpc = localAppConnectorWrites(yield* connectorHandlers);
  const save = (servers: ReadonlyArray<SharedMcpServer>) =>
    Effect.gen(function* () {
      const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
    });
  return { rpc, save };
});

/** The shared servers, by name, a new thread on `agent` opens its session with. */
const openedWith = (agent: "antigravity" | "codex" = "antigravity") =>
  Effect.gen(function* () {
    const runtimes = yield* ThreadRuntimes;
    const fake = yield* FakeAgentControl;
    const thread = yield* runtimes.create({
      projectRoot: "/work/repo",
      checkout: { kind: "main", path: "/work/repo" },
      model: { agent, model: "default" },
      input: { text: "go" },
    });
    const options = yield* waitFor(
      `${agent}'s session`,
      fake.latest(thread.id).pipe(Effect.map((each) => each.options)),
    );
    return (options.sharedMcpServers ?? []).map((server) => server.name);
  });

describe("the MCP servers Gram gives every agent", () => {
  it.effect("are read and changed only from this computer's app", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { rpc, save } = yield* appRpcs;
      const forged = { headers: { [LOCAL_APP_HEADER]: "1" } };
      const revision = sharedListRevision([]);
      for (const call of [undefined, { headers: {} }, forged]) {
        const refused = yield* rpc["connectors.shared.set"](
          { servers: [DOCS], revision },
          call,
        ).pipe(Effect.flip);
        expect(refused.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
        const unread = yield* rpc["connectors.shared.state"](undefined, call).pipe(Effect.flip);
        expect(unread.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
      }
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();
      expect((yield* save([DOCS])).servers).toEqual([DOCS]);
      yield* save([]);
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it("never go out with the settings a window is sent, which a fronted viewer may read", () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      agents: { ...DEFAULT_SETTINGS.agents, sharedMcpServers: [LINT] },
    };
    expect(sentSettings(settings).agents).not.toHaveProperty("sharedMcpServers");
  });

  it.effect("refuse a save made from a list that changed since, and keep the newer one", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { rpc, save } = yield* appRpcs;
      yield* save([LINT]);
      // One window read the list with lint in it; another then removed lint and added docs.
      const stale = (yield* rpc["connectors.shared.state"](undefined, LOCAL)).revision;
      yield* save([DOCS]);
      const refused = yield* rpc["connectors.shared.set"](
        { servers: [LINT, { ...DOCS, name: "kb" }], revision: stale },
        LOCAL,
      ).pipe(Effect.flip);
      expect(refused.message).toBe(CHANGED_ELSEWHERE);
      expect((yield* store.getSettings).agents.sharedMcpServers).toEqual([DOCS]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keep the list as it was when one entry is refused", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { save } = yield* appRpcs;
      yield* save([DOCS]);
      const leak: SharedMcpServer = {
        name: "leak",
        server: { type: "http", url: "https://mcp.example.test/?token=abc" },
      };
      const refused = yield* save([DOCS, leak]).pipe(Effect.flip);
      expect(refused.message).toContain("credential");
      expect((yield* store.getSettings).agents.sharedMcpServers).toEqual([DOCS]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("go to no agent while the stored list isn't the one last confirmed here", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const { rpc, save } = yield* appRpcs;
      yield* save([DOCS]);
      // A program running as the person writes the settings store past Gram.
      yield* store.updateSettings((settings) => ({
        ...settings,
        agents: { ...settings.agents, sharedMcpServers: [DOCS, LINT] },
      }));
      expect(yield* openedWith()).toEqual([]);
      const state = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      expect(state.confirmed).toBe(false);
      // The person confirms it in Settings, and agents get it again.
      yield* rpc["connectors.shared.set"](
        { servers: state.servers, revision: state.revision },
        LOCAL,
      );
      expect(yield* openedWith()).toEqual(["docs", "lint"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("reach a session on an agent they're on, and stay off one they're off for", () =>
    Effect.gen(function* () {
      const fake = yield* FakeAgentControl;
      const runtimes = yield* ThreadRuntimes;
      const { save } = yield* appRpcs;
      yield* save([DOCS, { ...LINT, offFor: ["codex"] }]);
      const thread = yield* runtimes.create({
        projectRoot: "/work/repo",
        checkout: { kind: "main", path: "/work/repo" },
        model: { agent: "antigravity", model: "default" },
        input: { text: "go" },
      });
      const options = yield* waitFor(
        "the session",
        fake.latest(thread.id).pipe(Effect.map((each) => each.options)),
      );
      expect(options.sharedMcpServers).toEqual([
        { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
        { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
      ]);
      expect(yield* openedWith("codex")).toEqual(["docs"]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "are narrowed by the thread's role and lists, and withheld when that can't be decided",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const { save } = yield* appRpcs;
        yield* save([DOCS, LINT]);
        const under = (policy: SessionPolicy | "fails") =>
          Effect.gen(function* () {
            yield* runtimes.setSessionPolicy({
              forThread: () =>
                policy === "fails" ? Effect.die("no workspace") : Effect.succeed(policy),
            });
            return yield* openedWith();
          });
        expect(
          yield* under({ audience: "worker", outwardGate: undefined, mcpDenylist: ["docs"] }),
        ).toEqual(["lint"]);
        expect(yield* under({ audience: "orchestrator", outwardGate: undefined })).toEqual([]);
        expect(
          yield* under({ audience: "worker", outwardGate: undefined, confineWrites: true }),
        ).toEqual([]);
        expect(
          yield* under({ audience: "plain", outwardGate: undefined, noSharedServers: true }),
        ).toEqual([]);
        // The role's policy couldn't be read: the thread may be an orchestrator or held to a list.
        expect(yield* under("fails")).toEqual([]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "restart a live session on an agent they changed, and reload no agent's own config",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const { save } = yield* appRpcs;
        const thread = yield* runtimes.create({
          projectRoot: "/work/repo",
          checkout: { kind: "main", path: "/work/repo" },
          model: { agent: "codex", model: "default" },
        });
        yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
        yield* save([DOCS]);
        const reopened = yield* waitFor(
          "the session reopened with the server",
          fake
            .latest(thread.id)
            .pipe(Effect.map((session) => session.options.sharedMcpServers?.length === 1)),
        );
        expect(reopened).toBe(true);
        expect(fake.configReloads).toEqual([]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
