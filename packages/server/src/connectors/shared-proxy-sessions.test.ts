import { beforeEach, describe, expect, it } from "@effect/vitest";
import type { ServerEvent, SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { EventHub } from "../events/event-hub.ts";
import { localAppHeadersForTests } from "../http/local-app.ts";
import { connectorHandlers, localAppConnectorWrites } from "../rpc/handlers/connectors.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { ProxiedRuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { SharedProxyTokens } from "./shared-proxy-tokens.ts";
import { forgetSharedSeal } from "./shared-seal.ts";
import { HEADER_VALUE_REFUSED } from "./shared-servers.ts";

const KEY = "synthetic-key-9b41e0";
const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs", headers: ["x-api-key"] },
};
const LOCAL = { headers: localAppHeadersForTests() };

const rpcs = Effect.gen(function* () {
  const rpc = localAppConnectorWrites(yield* connectorHandlers);
  const save = (servers: ReadonlyArray<SharedMcpServer>) =>
    Effect.gen(function* () {
      const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
      return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
    });
  const setKey = (value: string) =>
    rpc["connectors.shared.setValue"](
      { server: DOCS, name: "x-api-key", value: Redacted.make(value) },
      LOCAL,
    );
  return { save, setKey };
});

/** A new thread's session on Antigravity, and the token it was given for `docs`, if any. */
const opened = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const fake = yield* FakeAgentControl;
  const thread = yield* runtimes.create({
    projectRoot: "/work/repo",
    checkout: { kind: "main", path: "/work/repo" },
    model: { agent: "antigravity", model: "default" },
    input: { text: "go" },
  });
  const session = yield* waitFor("the session", fake.latest(thread.id));
  return { threadId: thread.id, session, token: tokenOf(session.options.sharedMcpServers) };
});

const tokenOf = (
  servers: ReadonlyArray<{ type: string; headers?: Record<string, string> }> | undefined,
) =>
  servers
    ?.find((each) => each.type === "http")
    ?.headers?.["authorization"]?.replace(/^Bearer /, "");

beforeEach(() => forgetSharedSeal());

describe("a session given a shared server with a key", () => {
  it.effect("gets the proxy's address and a token of its own, never the server's address", () =>
    Effect.gen(function* () {
      const { save, setKey } = yield* rpcs;
      yield* save([DOCS]);
      yield* setKey(KEY);
      const { threadId, session, token } = yield* opened;
      const [given] = session.options.sharedMcpServers ?? [];
      expect(given).toMatchObject({ type: "http", name: "docs" });
      expect(given?.type === "http" && given.url).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/mcp\/shared\/docs$/,
      );
      expect(JSON.stringify(session.options)).not.toContain("mcp.example.test");
      expect(JSON.stringify(session.options)).not.toContain(KEY);
      expect((yield* (yield* SharedProxyTokens).holderOf(token!))?.threadId).toBe(threadId);
    }).pipe(Effect.provide(ProxiedRuntimeTestLayer)),
  );

  it.effect(
    "loses its token when its session ends, when the server is taken away, and when its thread closes",
    () =>
      Effect.gen(function* () {
        const { save, setKey } = yield* rpcs;
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const tokens = yield* SharedProxyTokens;
        yield* save([DOCS]);
        yield* setKey(KEY);

        const ending = yield* opened;
        yield* ending.session.completeTurn();
        yield* waitFor(
          "idle",
          runtimes.status(ending.threadId).pipe(Effect.map((s) => s === "idle")),
        );
        yield* TestClock.adjust("15 minutes");
        yield* waitFor(
          "cold",
          runtimes.status(ending.threadId).pipe(Effect.map((s) => s === "cold")),
        );
        expect(yield* tokens.holderOf(ending.token!)).toBeUndefined();

        const changed = yield* opened;
        yield* changed.session.completeTurn();
        yield* waitFor(
          "idle",
          runtimes.status(changed.threadId).pipe(Effect.map((s) => s === "idle")),
        );
        const besides = yield* tokens.issue(changed.threadId);
        yield* save([{ ...DOCS, offFor: ["antigravity"] }]);
        yield* waitFor(
          "reopened without the server",
          fake
            .latest(changed.threadId)
            .pipe(Effect.map((s) => (s.options.sharedMcpServers ?? []).length === 0)),
        );
        expect(yield* tokens.holderOf(changed.token!)).toBeUndefined();
        expect(yield* tokens.holderOf(besides)).toBeUndefined();

        yield* save([DOCS]);
        const closing = yield* opened;
        expect(yield* tokens.holderOf(closing.token!)).toBeDefined();
        const held = yield* tokens.issue(closing.threadId);
        yield* runtimes.close(closing.threadId).pipe(Effect.ignore);
        expect(yield* tokens.holderOf(closing.token!)).toBeUndefined();
        expect(yield* tokens.holderOf(held)).toBeUndefined();
      }).pipe(Effect.provide(ProxiedRuntimeTestLayer)),
  );

  it.effect("never shows the key, should the agent echo it back", () =>
    Effect.gen(function* () {
      const { save, setKey } = yield* rpcs;
      yield* save([DOCS]);
      yield* setKey(KEY);
      const hub = yield* EventHub;
      const events: Array<ServerEvent> = [];
      yield* Effect.forkScoped(
        Stream.runForEach(
          hub.serverEvents(Effect.succeed<ServerEvent>({ type: "threads.snapshot", threads: [] })),
          (event) => Effect.sync(() => void events.push(event)),
        ),
      );
      yield* waitFor(
        "the subscription",
        Effect.sync(() => events.length > 0),
      );
      const { session } = yield* opened;
      yield* session.emit({ type: "notice", level: "error", message: `docs said: bad key ${KEY}` });
      const title = yield* waitFor(
        "the notice",
        Effect.sync(() => events.flatMap((e) => (e.type === "notify" ? [e.title] : []))[0]),
      );
      expect(title).toBe("docs said: bad key <docs>");
    }).pipe(Effect.scoped, Effect.provide(ProxiedRuntimeTestLayer)),
  );

  it.effect("takes no key a header can't carry as typed", () =>
    Effect.gen(function* () {
      const { save, setKey } = yield* rpcs;
      yield* save([DOCS]);
      for (const value of ["kéy-with-latin-1", "key-🔑-emoji-01"])
        expect((yield* setKey(value).pipe(Effect.flip)).message, value).toBe(HEADER_VALUE_REFUSED);
    }).pipe(Effect.provide(ProxiedRuntimeTestLayer)),
  );
});
