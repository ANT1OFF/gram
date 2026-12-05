import { beforeEach, describe, expect, it } from "@effect/vitest";
import type { SharedMcpServer } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { connectorHandlers, localAppConnectorWrites } from "../rpc/handlers/connectors.ts";
import { RuntimeTestLayer } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { makeSharedProxyTargets } from "./shared-proxy.ts";
import { forgetSharedSeal, sharedSeal, sharedSignIns, sharedValueStore } from "./shared-seal.ts";

const KEY = "synthetic-key-9b41e0";
const DOCS: SharedMcpServer = {
  name: "docs",
  server: { type: "http", url: "https://mcp.example.test/docs", headers: ["x-api-key"] },
};
const LOCAL = { headers: localAppHeadersForTests() };

beforeEach(() => forgetSharedSeal());

describe("where Gram's shared MCP proxy sends a thread's request", () => {
  it.effect("is decided on each request, by the same rules a session open takes", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const runtimes = yield* ThreadRuntimes;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const save = (servers: ReadonlyArray<SharedMcpServer>) =>
        Effect.gen(function* () {
          const { revision } = yield* rpc["connectors.shared.state"](undefined, LOCAL);
          return yield* rpc["connectors.shared.set"]({ servers, revision }, LOCAL);
        });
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
      const target = () => targets.targetFor(thread.id, "docs");

      yield* save([DOCS]);
      expect(yield* target()).toBeUndefined();
      yield* rpc["connectors.shared.setValue"](
        { server: DOCS, name: "X-Api-Key", value: Redacted.make(KEY) },
        LOCAL,
      );
      expect(yield* target()).toEqual({
        url: "https://mcp.example.test/docs",
        headers: { "x-api-key": KEY },
      });
      // Turned off for the thread's agent: the next request is refused, its session still open.
      yield* save([{ ...DOCS, offFor: ["antigravity"] }]);
      expect(yield* target()).toBeUndefined();
      yield* save([DOCS]);
      expect(yield* target()).toBeDefined();
      // Re-pointed past Gram: the key goes nowhere it wasn't entered for.
      yield* store.updateSettings((settings) => ({
        ...settings,
        agents: {
          ...settings.agents,
          sharedMcpServers: [
            { ...DOCS, server: { ...DOCS.server, url: "https://elsewhere.test/mcp" } },
          ],
        },
      }));
      expect(yield* target()).toBeUndefined();
      expect(yield* targets.targetFor(thread.id, "elsewhere")).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
