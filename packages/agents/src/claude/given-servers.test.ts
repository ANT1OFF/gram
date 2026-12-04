import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness, openSession, query } from "./session-harness.ts";

describe("the servers a Claude session is given", () => {
  it.effect("adds the shared servers it is given, leaving a name Claude Code has to its own", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "gram-claude-shared-"));
      writeFileSync(
        join(home, ".claude.json"),
        JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://own.example.test" } } }),
      );
      const h = harness({ env: { HOME: home } });
      yield* openSession({
        sharedMcpServers: [
          { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
          { type: "http", name: "kb", url: "https://mcp.example.test/kb" },
          { type: "stdio", name: "lint", command: "lint-mcp", args: ["--stdio"] },
        ],
      }).pipe(Effect.provide(h.layer));
      expect(query(h).options.mcpServers).toEqual({
        kb: { type: "http", url: "https://mcp.example.test/kb" },
        lint: { type: "stdio", command: "lint-mcp", args: ["--stdio"] },
      });
    }).pipe(Effect.scoped),
  );

  const SEARCH = {
    type: "stdio" as const,
    name: "search",
    command: "search-mcp",
    args: ["--stdio"],
    env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
  };

  it.effect("gives a server's values over stdin, never on the command line", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "gram-claude-values-"));
      const h = harness({ env: { HOME: home }, cliVersion: "2.1.330" });
      yield* openSession({ sharedMcpServers: [SEARCH] }).pipe(Effect.provide(h.layer));
      const options = query(h).options;
      expect(options.mcpServers).toEqual({
        search: {
          type: "stdio",
          command: "search-mcp",
          args: ["--stdio"],
          env: { SEARCH_TOKEN: "synthetic-value-6f1c2a" },
        },
      });
      expect(options.mcpServersDelivery).toBe("initialize");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "leaves out a server with values for a Claude Code that takes servers only as arguments",
    () =>
      Effect.gen(function* () {
        const home = mkdtempSync(join(tmpdir(), "gram-claude-values-"));
        for (const cliVersion of ["2.1.329", undefined]) {
          const h = harness({
            env: { HOME: home },
            ...(cliVersion === undefined ? {} : { cliVersion }),
          });
          yield* openSession({
            sharedMcpServers: [
              SEARCH,
              { type: "stdio", name: "lint", command: "lint-mcp", args: [] },
            ],
          }).pipe(Effect.provide(h.layer));
          const options = query(h).options;
          expect(Object.keys(options.mcpServers ?? {}), cliVersion).toEqual(["lint"]);
          expect(options.mcpServersDelivery, cliVersion).toBeUndefined();
        }
      }).pipe(Effect.scoped),
  );

  it.effect("names a server rather than echo a value it was given in a connector error", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "gram-claude-values-"));
      const h = harness({ env: { HOME: home }, cliVersion: "2.1.330" });
      const seen: Array<string | undefined> = [];
      const session = yield* openSession({
        sharedMcpServers: [SEARCH],
        onConnectorsSeen: ({ connectors }) => {
          seen.push(...connectors.map((each) => each.error));
        },
      }).pipe(Effect.provide(h.layer));
      query(h).mcpStatuses = [
        {
          name: "search",
          status: "failed",
          error: "startup failed: SEARCH_TOKEN=synthetic-value-6f1c2a",
        },
      ];
      const statuses = yield* session.connectors!.status;
      expect(statuses.find((each) => each.name === "search")?.error).toBe(
        "startup failed: SEARCH_TOKEN=<search>",
      );
      expect(seen).toEqual(["startup failed: SEARCH_TOKEN=<search>"]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives a proxied server's session token over stdin too, or not at all", () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "gram-claude-proxy-"));
      const proxied = {
        type: "http" as const,
        name: "docs",
        url: "http://127.0.0.1:4100/mcp/shared/docs",
        headers: { authorization: "Bearer session-token" },
      };
      const current = harness({ env: { HOME: home }, cliVersion: "2.1.330" });
      yield* openSession({ sharedMcpServers: [proxied] }).pipe(Effect.provide(current.layer));
      expect(query(current).options.mcpServersDelivery).toBe("initialize");
      expect(query(current).options.mcpServers?.["docs"]).toEqual({
        type: "http",
        url: proxied.url,
        headers: proxied.headers,
      });
      const older = harness({ env: { HOME: home }, cliVersion: "2.1.300" });
      yield* openSession({ sharedMcpServers: [proxied] }).pipe(Effect.provide(older.layer));
      expect(query(older).options.mcpServers?.["docs"]).toBeUndefined();
    }).pipe(Effect.scoped),
  );
});
