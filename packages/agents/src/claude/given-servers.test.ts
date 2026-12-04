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
});
