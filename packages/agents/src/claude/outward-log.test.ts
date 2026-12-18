import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { harness, openSession, query, signal } from "./session-harness.ts";

const linesOf = (file: string): ReadonlyArray<unknown> =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line): unknown => JSON.parse(line));

describe("Claude's outward log", () => {
  it.effect("writes an outward command to the log before its PreToolUse hook lets it run", () =>
    Effect.gen(function* () {
      const log = join(mkdtempSync(join(tmpdir(), "gram-outward-log-")), "thread.jsonl");
      const h = harness();
      yield* openSession({ outwardLog: log, outwardGate: "irreversible" }).pipe(
        Effect.provide(h.layer),
      );
      expect(linesOf(log)).toMatchObject([{ kind: "opened", agent: "claude", logs: true }]);
      const gate = query(h).options.hooks?.PreToolUse?.[0]?.hooks[0];
      if (gate === undefined) throw new Error("no PreToolUse hook");
      const hook = (command: string, id: string) =>
        Effect.promise(() =>
          gate(
            {
              hook_event_name: "PreToolUse",
              session_id: "s",
              transcript_path: "/t",
              cwd: "/repo",
              tool_name: "Bash",
              tool_input: { command },
              tool_use_id: id,
            },
            id,
            { signal: signal() },
          ),
        );

      // Ungated at this level, it runs as soon as the hook answers: the line is there by then.
      expect(yield* hook("git push origin HEAD:feat/x", "toolu_push")).toEqual({});
      expect(linesOf(log).at(-1)).toMatchObject({
        kind: "started",
        call: "toolu_push",
        steps: [{ doing: "push", branch: "feat/x" }],
      });
      // An ordinary command writes nothing.
      yield* hook("ls -la", "toolu_ls");
      expect(linesOf(log)).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
});
