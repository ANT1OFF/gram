import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { harness } from "./session-harness.ts";
import { CodexHost } from "./session.ts";

const status = (name: string) => ({
  name,
  runtimeStatus: "connected",
  toolsError: null,
  pluginId: null,
});
const appTools = { url: "http://127.0.0.1:4317/mcp", headers: { authorization: "Bearer tok" } };

describe("CodexHost and the shared MCP servers", () => {
  it.effect("adds the shared servers to the thread, leaving a name Codex has to its own", () =>
    Effect.gen(function* () {
      // Merged into the thread's table, the shared address would take Codex's own token with it.
      const h = harness({
        config: {
          mcp_servers: {
            docs: { url: "https://own.example.invalid/mcp", bearer_token_env_var: "OWN_TOKEN" },
          },
        },
        statuses: [status("gram"), status("docs")],
      });
      const host = yield* CodexHost.pipe(Effect.provide(h.layer));
      yield* host.open({
        threadId: ThreadId.make("t1"),
        cwd: "/repo",
        mcp: appTools,
        sharedMcpServers: [
          { type: "http", name: "docs", url: "https://mcp.example.invalid/docs" },
          { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
        ],
      });
      const started = h.calls.findLast(([method]) => method === "thread/start")![1] as {
        config?: { mcp_servers?: Record<string, unknown> };
      };
      expect(started.config?.mcp_servers).toEqual({
        lint: { enabled: true, command: "lint-mcp", args: ["--stdio"] },
        gram: expect.objectContaining({ enabled: true, url: appTools.url }),
      });
    }),
  );

  it.effect("keeps a shared server off in a thread that switched it off, across a restart", () =>
    Effect.gen(function* () {
      const h = harness({ statuses: [status("gram"), status("lint")] });
      const host = yield* CodexHost.pipe(Effect.provide(h.layer));
      const open = () =>
        host.open({
          threadId: ThreadId.make("t1"),
          cwd: "/repo",
          mcp: appTools,
          sharedMcpServers: [{ type: "stdio", name: "lint", command: "lint-mcp", args: [] }],
        });
      const session = yield* open();
      expect(yield* session.connectors!.setEnabled("lint", false)).toBe("restart");
      yield* open();
      const started = h.calls.findLast(([method]) => method === "thread/start")![1] as {
        config?: { mcp_servers?: Record<string, unknown> };
      };
      expect(started.config?.mcp_servers?.["lint"]).toMatchObject({
        enabled: false,
        command: "lint-mcp",
      });
    }),
  );

  it.effect("gives a stdio server's values as its env, never as a variable Codex reads", () =>
    Effect.gen(function* () {
      const h = harness({ statuses: [status("search")] });
      const host = yield* CodexHost.pipe(Effect.provide(h.layer));
      yield* host.open({
        threadId: ThreadId.make("t1"),
        cwd: "/repo",
        sharedMcpServers: [
          {
            type: "stdio",
            name: "search",
            command: "search-mcp",
            args: [],
            env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
          },
        ],
      });
      const started = h.calls.findLast(([method]) => method === "thread/start")![1] as {
        config?: { mcp_servers?: Record<string, unknown> };
      };
      expect(started.config?.mcp_servers?.["search"]).toEqual({
        enabled: true,
        command: "search-mcp",
        args: [],
        env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
      });
    }),
  );

  it.effect("names a server rather than echo a value it was given in a connector error", () =>
    Effect.gen(function* () {
      const h = harness({
        statuses: [
          {
            ...status("search"),
            toolsError: "startup failed: SEARCH_TOKEN=synthetic-value-6f1c2a",
          },
        ],
      });
      const host = yield* CodexHost.pipe(Effect.provide(h.layer));
      const session = yield* host.open({
        threadId: ThreadId.make("t1"),
        cwd: "/repo",
        sharedMcpServers: [
          {
            type: "stdio",
            name: "search",
            command: "search-mcp",
            args: [],
            env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
          },
        ],
      });
      const statuses = yield* session.connectors!.status;
      expect(statuses.find((each) => each.name === "search")?.error).toBe(
        "startup failed: SEARCH_TOKEN=<search>",
      );
    }),
  );

  it.effect("gives a proxied server's session token as its http header", () =>
    Effect.gen(function* () {
      const h = harness({ statuses: [status("kbase")] });
      const host = yield* CodexHost.pipe(Effect.provide(h.layer));
      yield* host.open({
        threadId: ThreadId.make("t1"),
        cwd: "/repo",
        sharedMcpServers: [
          {
            type: "http" as const,
            name: "kbase",
            url: "http://127.0.0.1:4100/mcp/shared/kbase",
            headers: { authorization: "Bearer session-token" },
          },
        ],
      });
      const started = h.calls.findLast(([method]) => method === "thread/start")![1] as {
        config?: { mcp_servers?: Record<string, unknown> };
      };
      expect(started.config?.mcp_servers?.["kbase"]).toEqual({
        enabled: true,
        url: "http://127.0.0.1:4100/mcp/shared/kbase",
        http_headers: { authorization: "Bearer session-token" },
      });
    }),
  );
});
