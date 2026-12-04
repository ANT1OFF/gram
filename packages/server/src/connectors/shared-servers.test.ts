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
import type { SessionPolicy } from "../runtime/session-policy.ts";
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
        const refused = yield* rpc["connectors.shared.set"]({ servers: [DOCS] }, call).pipe(
          Effect.flip,
        );
        expect(refused.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
      }
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();

      const { servers } = yield* rpc["connectors.shared.set"]({ servers: [DOCS] }, LOCAL);
      expect(servers).toEqual([DOCS]);
      const cleared = yield* rpc["connectors.shared.set"]({ servers: [] }).pipe(Effect.flip);
      expect(cleared.message).toBe(CONNECTOR_WRITES_LOCAL_ONLY);
      yield* rpc["connectors.shared.set"]({ servers: [] }, LOCAL);
      expect((yield* store.getSettings).agents.sharedMcpServers).toBeUndefined();
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect("keep the list as it was when one entry is refused", () =>
    Effect.gen(function* () {
      const store = yield* ThreadStore;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      yield* rpc["connectors.shared.set"]({ servers: [DOCS] }, LOCAL);
      const refused = yield* rpc["connectors.shared.set"](
        {
          servers: [
            DOCS,
            { name: "leak", server: { type: "http", url: "https://mcp.example.test/?token=abc" } },
          ],
        },
        LOCAL,
      ).pipe(Effect.flip);
      expect(refused.message).toContain("credential");
      expect((yield* store.getSettings).agents.sharedMcpServers).toEqual([DOCS]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );

  it.effect(
    "reach the next session of a thread on an agent they're on, and stay off one they're off for",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const rpc = localAppConnectorWrites(yield* connectorHandlers);
        yield* rpc["connectors.shared.set"](
          {
            servers: [
              DOCS,
              {
                name: "lint",
                server: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
                offFor: ["codex"],
              },
            ],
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

  it.effect(
    "restart a live session on an agent they changed, and reload no agent's own config",
    () =>
      Effect.gen(function* () {
        const runtimes = yield* ThreadRuntimes;
        const fake = yield* FakeAgentControl;
        const rpc = localAppConnectorWrites(yield* connectorHandlers);
        const thread = yield* runtimes.create({
          projectRoot: "/work/repo",
          checkout: { kind: "main", path: "/work/repo" },
          model: { agent: "codex", model: "default" },
        });
        yield* waitFor("idle", runtimes.status(thread.id).pipe(Effect.map((s) => s === "idle")));
        yield* rpc["connectors.shared.set"]({ servers: [DOCS] }, LOCAL);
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

  it.effect("are narrowed by the thread's role and lists before anything leaves the server", () =>
    Effect.gen(function* () {
      const runtimes = yield* ThreadRuntimes;
      const fake = yield* FakeAgentControl;
      const rpc = localAppConnectorWrites(yield* connectorHandlers);
      yield* rpc["connectors.shared.set"](
        {
          servers: [
            DOCS,
            { name: "lint", server: { type: "stdio", command: "lint-mcp", args: [] } },
          ],
        },
        LOCAL,
      );
      const opened = (policy: SessionPolicy) =>
        Effect.gen(function* () {
          yield* runtimes.setSessionPolicy({ forThread: () => Effect.succeed(policy) });
          const thread = yield* runtimes.create({
            projectRoot: "/work/repo",
            checkout: { kind: "main", path: "/work/repo" },
            model: { agent: "antigravity", model: "default" },
            input: { text: "go" },
          });
          const session = yield* waitFor(
            "the session",
            fake.latest(thread.id).pipe(Effect.map((each) => each.options)),
          );
          return (session.sharedMcpServers ?? []).map((server) => server.name);
        });
      expect(
        yield* opened({ audience: "worker", outwardGate: undefined, mcpDenylist: ["docs"] }),
      ).toEqual(["lint"]);
      expect(yield* opened({ audience: "orchestrator", outwardGate: undefined })).toEqual([]);
      expect(
        yield* opened({ audience: "worker", outwardGate: undefined, confineWrites: true }),
      ).toEqual([]);
    }).pipe(Effect.provide(RuntimeTestLayer)),
  );
});
