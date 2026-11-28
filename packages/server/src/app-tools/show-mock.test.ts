import { describe, expect, it } from "@effect/vitest";
import {
  AppToolError,
  ThreadNotFound,
  type GramUIMessageChunk,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Proc } from "@gram/git";
import { gitPlatformTest } from "../git/platform.ts";
import { fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { bindAppTools } from "./registry.ts";
import { showMockTool } from "./show-mock.ts";

const THREAD = "t-mock" as ThreadId;

/** A worker's worktree holding a mock with two directions, and another mock outside it. */
const setup = Effect.gen(function* () {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-show-mock-")));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
  const worktree = join(dir, "repo", ".worktrees", "feat-needs-you-home");
  const mock = join(worktree, "docs", "design", "mocks", "needs-you-home");
  mkdirSync(join(mock, "shots"), { recursive: true });
  writeFileSync(
    join(mock, "mock.json"),
    JSON.stringify({
      title: "Needs you home",
      status: "in-review",
      current: 1,
      versions: [{ n: 1, file: "v1.html" }],
    }),
  );
  writeFileSync(join(mock, "v1.html"), "<!doctype html>");
  for (const shot of ["a-inbox-dark.png", "a-inbox-light.png", "c-popover-dark.png"]) {
    writeFileSync(join(mock, "shots", shot), "png");
  }
  const elsewhere = join(dir, "elsewhere", "mock.json");
  mkdirSync(join(dir, "elsewhere"));
  writeFileSync(elsewhere, JSON.stringify({ title: "Not yours", versions: [] }));

  const chunks: Array<GramUIMessageChunk> = [];
  const [tool] = bindAppTools(
    [
      showMockTool(
        {
          emitChunk: (_threadId, chunk) =>
            Effect.sync(() => {
              chunks.push(chunk);
              return "m-1" as never;
            }),
        },
        {
          getThread: (threadId) =>
            threadId === THREAD
              ? Effect.succeed({
                  id: THREAD,
                  checkout: { kind: "worktree", path: worktree },
                } as unknown as Thread)
              : Effect.fail(new ThreadNotFound({ threadId })),
        },
      ),
    ],
    THREAD,
  );
  return { mock, elsewhere, chunks, tool: tool! };
});

describe("show_mock", () => {
  it.effect("puts the mock's card in the reply, from its folder in the worktree", () =>
    Effect.gen(function* () {
      const { mock, chunks, tool } = yield* setup;
      expect(tool.descriptor.class).toBe("self");
      expect(yield* tool.run({ path: "docs/design/mocks/needs-you-home" })).toEqual({
        shown: "Needs you home",
        version: 1,
        page: join(mock, "v1.html"),
        directions: [
          { name: "A inbox", themes: ["dark", "light"] },
          { name: "C popover", themes: ["dark"] },
        ],
      });
      expect(chunks).toEqual([
        {
          type: "data-mock",
          id: expect.any(String),
          data: {
            title: "Needs you home",
            status: "in-review",
            version: 1,
            page: join(mock, "v1.html"),
            record: join(mock, "mock.json"),
            directions: [
              {
                name: "A inbox",
                shots: {
                  dark: join(mock, "shots", "a-inbox-dark.png"),
                  light: join(mock, "shots", "a-inbox-light.png"),
                },
              },
              { name: "C popover", shots: { dark: join(mock, "shots", "c-popover-dark.png") } },
            ],
          },
        },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows nothing for a mock outside the thread's folders", () =>
    Effect.gen(function* () {
      const { elsewhere, chunks, tool } = yield* setup;
      const error = yield* Effect.flip(tool.run({ path: elsewhere }));
      expect(error).toBeInstanceOf(AppToolError);
      expect(error.message).toContain("mock.json is outside this thread's folders");
      expect(chunks).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("shows a mock from the workspace's shared folder, which the thread may read", () =>
    Effect.gen(function* () {
      const { mock, elsewhere } = yield* setup;
      const shared = join(elsewhere, "..");
      writeFileSync(
        elsewhere,
        JSON.stringify({ title: "Not yours", versions: [{ n: 1, file: "v1.html" }] }),
      );
      writeFileSync(join(shared, "v1.html"), "<!doctype html>");
      const chunks: Array<GramUIMessageChunk> = [];
      const [tool] = bindAppTools(
        [
          showMockTool(
            {
              emitChunk: (_threadId, chunk) =>
                Effect.sync(() => {
                  chunks.push(chunk);
                  return "m-1" as never;
                }),
            },
            {
              getThread: () =>
                Effect.succeed({
                  id: THREAD,
                  checkout: { kind: "worktree", path: mock },
                } as unknown as Thread),
            },
            () =>
              Effect.succeed({
                roots: [mock],
                shared: { here: shared, there: undefined, inStep: Effect.void },
                machine: undefined,
                secrets: [],
              }),
          ),
        ],
        THREAD,
      );
      // Before this change: "mock.json is outside this thread's folders".
      expect(yield* tool!.run({ path: elsewhere })).toMatchObject({ shown: "Not yours" });
      expect(chunks).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("from another machine, checks the mock before it publishes any copy of it", () =>
    Effect.gen(function* () {
      const { mock } = yield* setup;
      const proc = yield* Proc;
      const here = join(mock, "..", "..", "..", "..", "..", "..", "here-shared");
      mkdirSync(here, { recursive: true });
      const chunks: Array<GramUIMessageChunk> = [];
      const [tool] = bindAppTools(
        [
          showMockTool(
            {
              emitChunk: (_threadId, chunk) =>
                Effect.sync(() => {
                  chunks.push(chunk);
                  return "m-1" as never;
                }),
            },
            {
              getThread: () =>
                Effect.succeed({
                  id: THREAD,
                  checkout: { kind: "worktree", path: mock },
                } as unknown as Thread),
            },
            () =>
              Effect.succeed({
                roots: [mock],
                shared: { here, there: undefined, inStep: Effect.void },
                machine: { name: "cachyos", reads: fileReadsOn(proc), files: filesOn(proc) },
                secrets: [],
              }),
          ),
        ],
        THREAD,
      );
      // A version the record doesn't have: refused, and nothing is published.
      const refused = yield* Effect.flip(tool!.run({ path: join(mock, "mock.json"), version: 9 }));
      expect(refused.message).toContain("has no version 9");
      expect(chunks).toEqual([]);
      const files = (dir: string): Array<string> =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
          entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
        );
      expect(files(here)).toEqual([]);
      // The version it has: published, the card naming where the copy now is.
      const shown = (yield* tool!.run({ path: join(mock, "mock.json") })) as { page: string };
      expect(shown.page.startsWith(join(here, "attachments"))).toBe(true);
      expect(shown.page).not.toContain(".gram-copy");
      expect(readFileSync(shown.page, "utf8")).toBe("<!doctype html>");
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );
});
