import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { antigravityGeminiDir } from "../gateway/antigravity-owned-home.ts";
import { bindAppTools } from "./registry.ts";
import { savedOutputTool } from "./saved-output.ts";

const me = ThreadId.make("me");
const other = ThreadId.make("other");
const session = { antigravityConversationId: "12345678-1234-1234-1234-123456789abc" };
const fixture = Effect.acquireRelease(
  Effect.sync(() => {
    const root = mkdtempSync(join(tmpdir(), "gram-output-"));
    const file = join(
      antigravityGeminiDir(root),
      "antigravity-cli/brain",
      session.antigravityConversationId,
      ".system_generated/steps/24/output.txt",
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "one\r\n[a] hit\nthree\n[a] again\n");
    const bind = (thread = me, current = () => session) =>
      bindAppTools(
        [savedOutputTool(root, (id) => Effect.succeed(id === me ? current() : {}))],
        thread,
      )[0]!;
    return { root, file, bind };
  }),
  ({ root }) => Effect.sync(() => rmSync(root, { recursive: true, force: true })),
);

describe.skipIf(process.platform !== "linux" && process.platform !== "darwin")(
  "read_saved_output",
  () => {
    it.effect(
      "reads only the bound live conversation with line numbers, literal search and tail",
      () =>
        Effect.gen(function* () {
          const { bind, file } = yield* fixture;
          const { run, descriptor } = bind();
          expect(descriptor.class).toBe("read");
          expect(yield* run({ step: 24, start: 1, limit: 2 })).toEqual({
            lines: [
              { line: 1, text: "one" },
              { line: 2, text: "[a] hit" },
            ],
            truncated: true,
          });
          expect(yield* run({ step: 24, start: 3, search: "[a]" })).toEqual({
            lines: [{ line: 4, text: "[a] again" }],
            truncated: false,
          });
          expect(yield* run({ step: 24, tail: 1 })).toEqual({
            lines: [{ line: 4, text: "[a] again" }],
            truncated: false,
          });
          writeFileSync(file, "\nlast");
          expect(yield* run({ step: 24, tail: 1 })).toEqual({
            lines: [{ line: 2, text: "last" }],
            truncated: false,
          });
          for (const tool of [
            bind(other),
            bind(me, () => ({ ...session })),
            bind(me, () => ({ antigravityConversationId: "../other" })),
          ])
            expect((yield* Effect.flip(tool.run({ step: 24 }))).message).toContain("No readable");
        }),
    );

    it.effect(
      "refuses path selection, invalid bounds, missing files, and oversized files and caps long lines",
      () =>
        Effect.gen(function* () {
          const { bind, file } = yield* fixture;
          const { run } = bind();
          for (const args of [
            { step: 24, path: file },
            { step: 24, threadId: other },
            { step: 24, conversationId: "other" },
            { step: "../24" },
            { step: 1.5 },
            { step: -1 },
            { step: 24, start: 0 },
            { step: 24, limit: 301 },
            { step: 24, tail: 0 },
            { step: 24, tail: 1, search: "a" },
            { step: 23 },
          ])
            expect((yield* Effect.flip(run(args))).tool).toBe("read_saved_output");
          writeFileSync(file, "x".repeat(20000));
          expect(yield* run({ step: 24 })).toEqual({
            lines: [{ line: 1, text: "x".repeat(16384) }],
            truncated: true,
          });
          writeFileSync(file, Buffer.alloc(4 * 1024 * 1024 + 1));
          expect((yield* Effect.flip(run({ step: 24 }))).message).toContain("4 MiB");
        }),
    );

    it.effect("does not invent an empty line at the exact character cap", () =>
      Effect.gen(function* () {
        const { file, bind } = yield* fixture;
        const { run } = bind();
        const text = "x".repeat(16384);
        writeFileSync(file, text + "\nFAIL: 3 tests failed");
        expect(yield* run({ step: 24 })).toEqual({ lines: [{ line: 1, text }], truncated: true });
        writeFileSync(file, text + "\n");
        expect(yield* run({ step: 24 })).toEqual({ lines: [{ line: 1, text }], truncated: false });
      }),
    );

    it.effect("preserves the end of long tails, including an oversized final line", () =>
      Effect.gen(function* () {
        const { file, bind } = yield* fixture;
        const { run } = bind();
        const text = "x".repeat(16380);
        writeFileSync(file, "skip\n0123456789\r\n" + text + "\nend\n");
        expect(yield* run({ step: 24, tail: 3 })).toEqual({
          lines: [
            { line: 2, text: "9" },
            { line: 3, text },
            { line: 4, text: "end" },
          ],
          truncated: true,
        });
        writeFileSync(file, "skip\n" + text + "last");
        expect(yield* run({ step: 24, tail: 2 })).toEqual({
          lines: [{ line: 2, text: text + "last" }],
          truncated: true,
        });
        writeFileSync(file, "prefix" + text + "last");
        expect(yield* run({ step: 24, tail: 1 })).toEqual({
          lines: [{ line: 1, text: text + "last" }],
          truncated: true,
        });
      }),
    );

    it.effect("caps both ends at whole Unicode characters", () =>
      Effect.gen(function* () {
        const { file, bind } = yield* fixture;
        const { run } = bind();
        const text = "x".repeat(16383);
        writeFileSync(file, text + "😀" + text);
        for (const args of [{ step: 24 }, { step: 24, tail: 1 }])
          expect(yield* run(args)).toEqual({ lines: [{ line: 1, text }], truncated: true });
      }),
    );

    it.effect("refuses a directory as output and a symlink above the conversation", () =>
      Effect.gen(function* () {
        const { file, root, bind } = yield* fixture;
        const { run } = bind();
        const brain = join(antigravityGeminiDir(root), "antigravity-cli/brain");
        const otherBrain = join(root, "outside");
        renameSync(brain, otherBrain);
        symlinkSync(otherBrain, brain);
        expect((yield* Effect.flip(run({ step: 24 }))).message).toContain("No readable");
        rmSync(brain);
        renameSync(otherBrain, brain);
        rmSync(file);
        mkdirSync(file);
        expect((yield* Effect.flip(run({ step: 24 }))).message).toContain("No readable");
      }),
    );

    it.effect("refuses hard links and symlinks at the leaf and directory boundaries", () =>
      Effect.gen(function* () {
        const { root, file, bind } = yield* fixture;
        const { run } = bind();
        const target = join(root, "other");
        renameSync(file, target);
        for (const link of [linkSync, symlinkSync]) {
          link(target, file);
          expect((yield* Effect.flip(run({ step: 24 }))).message).toContain("No readable");
          rmSync(file);
        }
        renameSync(target, file);
        const dir = dirname(file);
        renameSync(dir, target);
        symlinkSync(target, dir);
        expect((yield* Effect.flip(run({ step: 24 }))).message).toContain("No readable");
      }),
    );
  },
);
