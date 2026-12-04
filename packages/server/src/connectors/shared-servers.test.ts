import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { LOCAL_APP_HEADER, localAppHeadersForTests } from "../http/local-app.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import {
  CONNECTOR_WRITES_LOCAL_ONLY,
  connectorHandlers,
  localAppConnectorWrites,
} from "../rpc/handlers/connectors.ts";
import { FakeAgentControl } from "../runtime/fake-agent.ts";
import { RuntimeTestLayer, waitFor } from "../runtime/test-harness.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";

const DOCS = {
  name: "docs",
  server: { type: "http" as const, url: "https://mcp.example.test/docs" },
};
const LOCAL = { headers: localAppHeadersForTests() };

describe("the MCP servers Gram gives every agent", () => {
  it.effect("are changed only from this computer's app, never a phone or a forged header", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      const forged = { headers: { [LOCAL_APP_HEADER]: "1" } };
      for (const call of [undefined, { headers: {} }, forged]) {
        const saved = yield* rpc["connectors.shared.save"](DOCS, call).pipe(Effect.flip);
        expect(saved.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
      }
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();

      const { servers } = yield* rpc["connectors.shared.save"](DOCS, LOCAL);
      expect(servers).toMatchObject([DOCS]);
      const removed = yield* rpc["connectors.shared.remove"]({ id: servers[0]!.id }).pipe(
        Effect.flip,
      );
      expect(removed.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
      yield* rpc["connectors.shared.remove"]({ id: servers[0]!.id }, LOCAL);
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "reach the next session of a thread on an agent they're on, and stay off one they're off for",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const rpc = localAppConnectorWrites(yield* connectorHandlers);
        yield* rpc["connectors.shared.save"](DOCS, LOCAL);
        yield* rpc["connectors.shared.save"](
          {
            name: "lint",
            server: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
            offFor: ["codex"],
          },
          LOCAL,
        );
        const open = (agent: "antigravity" | "codex") =>
          Effect.gen(function* () {
            const thread = yield* runtimes.create({
              projectRoot: "/work/repo",
              checkout: { kind: "main", path: "/work/repo" },
              model: { agent, model: "default" },
              input: { text: "go" },
            });
            return yield* waitFor(
              `${agent}'s session`,
              fake.latest(thread.id).pipe(Effect.map((session) => session.options)),
            );
          });
        expect((yield* open("antigravity")).sharedMcpServers).toEqual([
          { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
          { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
        ]);
        expect((yield* open("codex")).sharedMcpServers).toEqual([
          { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
        ]);
      }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
