// A mock a thread shows or asks with, placed the way the server places it (`threadPlacesHere` over
// the shared folders and the worker hosts): from the thread's worktree on this machine or another,
// or from its workspace's shared folder, by this machine's path to it or the thread's own. Nothing
// else: not a path outside them, a link that leads out of them, nor another workspace's folder.
import { describe, expect, it } from "@effect/vitest";
import {
  HostId,
  HostUnavailable,
  type GramUIMessageChunk,
  type Thread,
  ThreadId,
  ThreadNotFound,
  WorkspaceId,
} from "@gram/contracts";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { bindAppTools } from "../app-tools/registry.ts";
import { showMockTool } from "../app-tools/show-mock.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { type WorkerHost, WorkerHosts, type WorkerHostsShape } from "../host/worker-host.ts";
import { sharedOnHost } from "../shared/host-shared.ts";
import { makeSharedFolders, SharedFolders } from "../shared/shared-folders.ts";
import { BROUGHT_FOLDER, placedQuestion, threadPlacesHere } from "./places.ts";

const WS = WorkspaceId.make("ws-1");
const OTHER_WS = WorkspaceId.make("ws-2");
const MACHINE = HostId.make("machine-1");
const WORKER = ThreadId.make("t-worker");
const ORCHESTRATOR = ThreadId.make("t-orchestrator");

const write = (path: string, content: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const mockAt = (folder: string, title: string) => {
  write(join(folder, "v1.html"), `<!doctype html><title>${title}</title>`);
  write(
    join(folder, "mock.json"),
    JSON.stringify({ title, current: 1, versions: [{ n: 1, file: "v1.html" }] }),
  );
};

/**
 * This machine's data (`data/`, its shared folders under `data/shared/`) and an orchestrator's
 * worktree here; another machine (`there/`) with a worker's worktree and its mirror of the shared
 * folder. Mocks in each, one outside them all, and one in another workspace's shared folder, here
 * and in its mirror there.
 */
const setup = Effect.gen(function* () {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-thread-places-")));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
  const data = join(dir, "data");
  const sharedHere = join(data, "shared", WS);
  const otherHere = join(data, "shared", OTHER_WS);
  const orchestratorTree = join(dir, "here", "repo");
  const workerTree = join(dir, "there", "repo", ".worktrees", "feat-multi-repo");
  const mirrors = join(dir, "there", "shared");
  const outside = join(dir, "elsewhere", "multi-repo");
  mockAt(join(orchestratorTree, "docs", "design", "mocks", "multi-repo"), "Orchestrator's");
  mockAt(join(workerTree, "docs", "design", "mocks", "multi-repo"), "Worker's");
  mockAt(outside, "Not this thread's");
  mockAt(join(otherHere, "mocks", "multi-repo"), "Another workspace's");
  mockAt(join(mirrors, OTHER_WS, "mocks", "multi-repo"), "Another workspace's, there");

  const proc = yield* Proc;
  const machine = {
    id: MACHINE,
    name: "testbox",
    reads: fileReadsOn(proc),
    files: filesOn(proc),
    shared: sharedOnHost(mirrors),
  } as unknown as WorkerHost;
  const get = (id: HostId) =>
    id === MACHINE
      ? Effect.succeed(machine)
      : Effect.fail(new HostUnavailable({ hostId: id, message: "away" }));
  const folders = yield* makeSharedFolders(data, { get }, "1 hour", {
    round: "10 seconds",
    firstCopy: "10 seconds",
  });
  const threads: Record<string, Thread> = {
    [WORKER]: {
      id: WORKER,
      workspaceId: WS,
      checkout: { kind: "worktree", path: workerTree, hostId: MACHINE },
    } as unknown as Thread,
    [ORCHESTRATOR]: {
      id: ORCHESTRATOR,
      workspaceId: WS,
      checkout: { kind: "repo", path: orchestratorTree },
    } as unknown as Thread,
  };
  const store = {
    getThread: (id: ThreadId) =>
      Effect.fromNullishOr(threads[id]).pipe(
        Effect.mapError(() => new ThreadNotFound({ threadId: id })),
      ),
  };
  const placesOf = yield* threadPlacesHere.pipe(
    Effect.provideService(WorkerHosts, { get } as unknown as WorkerHostsShape),
    Effect.provideService(SharedFolders, folders),
  );
  // The shared folder here, and the worker's mirror of it there, opened as a session opens them.
  yield* folders.folderOf(WS);
  const mirror = (yield* machine.shared!.open(WS)).path;

  /** `ask_question` as a worker asks it: the question recorded with its mock placed. */
  const ask = placedQuestion(store, placesOf);
  const askedMock = (caller: ThreadId, mock: string) =>
    ask("ask_question", caller, { question: "Which layout?", mock }, (placed) =>
      Effect.succeed(placed.mock ?? ""),
    );

  const shown: Array<GramUIMessageChunk> = [];
  const showMock = (caller: ThreadId, path: string) => {
    const [tool] = bindAppTools(
      [
        showMockTool(
          {
            emitChunk: (_threadId, chunk) =>
              Effect.sync(() => {
                shown.push(chunk);
                return "m-1" as never;
              }),
          },
          store,
          placesOf,
        ),
      ],
      caller,
    );
    return tool!.run({ path }) as Effect.Effect<
      { readonly shown: string; readonly page: string },
      { readonly message: string }
    >;
  };
  return {
    dir,
    sharedHere,
    otherHere,
    orchestratorTree,
    workerTree,
    mirror,
    mirrors,
    outside,
    askedMock,
    showMock,
    shown,
  };
});

const refusal = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

const OUTSIDE = /is outside this thread's folders/;

describe("a thread's mock, placed where the server places it", () => {
  it.effect(
    "a worker on another machine attaches its mock from its worktree or the shared folder",
    () =>
      Effect.gen(function* () {
        const { sharedHere, mirror, askedMock } = yield* setup;
        // Written by the worker in its mirror of the shared folder, on its own machine.
        mockAt(join(mirror, "mocks", "multi-repo"), "Shared");
        const shared = yield* askedMock(WORKER, join(mirror, "mocks", "multi-repo", "v1.html"));
        // Brought in step and read from the folder here, which every device opens.
        expect(shared).toBe(join(sharedHere, "mocks", "multi-repo", "v1.html"));
        expect(readFileSync(shared, "utf8")).toContain("Shared");

        // From its worktree there: copied into the shared folder here, page and record together.
        const own = yield* askedMock(WORKER, "docs/design/mocks/multi-repo/mock.json");
        expect(relative(sharedHere, own).split("/")[0]).toBe(BROUGHT_FOLDER);
        expect(readFileSync(own, "utf8")).toContain("Worker's");
        expect(readFileSync(join(dirname(own), "v1.html"), "utf8")).toContain("Worker's");
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("show_mock shows a mock from the workspace's shared folder, from either machine", () =>
    Effect.gen(function* () {
      const { sharedHere, mirror, showMock, shown } = yield* setup;
      mockAt(join(sharedHere, "mocks", "multi-repo"), "Shared");
      const page = join(sharedHere, "mocks", "multi-repo", "v1.html");
      // An orchestrator on this machine, by this machine's path.
      expect(yield* showMock(ORCHESTRATOR, page)).toMatchObject({ page });
      // A worker on another machine, by its own mirror's path to the same page.
      expect(yield* showMock(WORKER, join(mirror, "mocks", "multi-repo", "v1.html"))).toMatchObject(
        { page },
      );
      expect(shown).toHaveLength(2);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("refuses a mock outside the thread's folders, on either machine", () =>
    Effect.gen(function* () {
      const { sharedHere, orchestratorTree, workerTree, outside, askedMock, showMock, shown } =
        yield* setup;
      const page = join(outside, "v1.html");
      for (const [caller, tree] of [
        [ORCHESTRATOR, orchestratorTree],
        [WORKER, workerTree],
      ] as const) {
        expect(yield* refusal(askedMock(caller, page))).toMatch(OUTSIDE);
        expect(yield* refusal(showMock(caller, page))).toMatch(OUTSIDE);
        expect(yield* refusal(askedMock(caller, relative(tree, page)))).toMatch(OUTSIDE);
      }
      // The orchestrator's worktree is no folder of the worker's, though it is on this machine.
      const theirs = join(orchestratorTree, "docs", "design", "mocks", "multi-repo", "v1.html");
      expect(yield* refusal(askedMock(WORKER, theirs))).toMatch(OUTSIDE);
      expect(yield* refusal(showMock(WORKER, theirs))).toMatch(OUTSIDE);
      expect(shown).toEqual([]);
      expect(existsSync(join(sharedHere, BROUGHT_FOLDER, "multi-repo"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("refuses a link in the thread's folders that leads out of them", () =>
    Effect.gen(function* () {
      const { sharedHere, orchestratorTree, workerTree, outside, askedMock, showMock, shown } =
        yield* setup;
      const leaving = join(sharedHere, "mocks", "leaving");
      mkdirSync(join(sharedHere, "mocks"), { recursive: true });
      symlinkSync(outside, leaving);
      symlinkSync(join(outside, "v1.html"), join(sharedHere, "mocks", "leaving.html"));
      symlinkSync(join(outside, "v1.html"), join(orchestratorTree, "leaving.html"));
      symlinkSync(join(outside, "v1.html"), join(workerTree, "leaving.html"));
      for (const caller of [ORCHESTRATOR, WORKER]) {
        for (const link of [join(leaving, "v1.html"), join(sharedHere, "mocks", "leaving.html")]) {
          expect(yield* refusal(askedMock(caller, link))).toMatch(OUTSIDE);
          expect(yield* refusal(showMock(caller, link))).toMatch(OUTSIDE);
        }
        expect(yield* refusal(showMock(caller, join(leaving, "mock.json")))).toMatch(OUTSIDE);
      }
      expect(yield* refusal(askedMock(ORCHESTRATOR, "leaving.html"))).toMatch(OUTSIDE);
      expect(yield* refusal(askedMock(WORKER, "leaving.html"))).toMatch(OUTSIDE);
      expect(shown).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("refuses another workspace's shared folder, here, there or through a link", () =>
    Effect.gen(function* () {
      const { sharedHere, otherHere, mirrors, askedMock, showMock, shown } = yield* setup;
      const theirs = join(otherHere, "mocks", "multi-repo");
      const theirsThere = join(mirrors, OTHER_WS, "mocks", "multi-repo");
      mkdirSync(join(sharedHere, "mocks"), { recursive: true });
      symlinkSync(theirs, join(sharedHere, "mocks", "theirs"));
      const named = [
        join(theirs, "v1.html"),
        join(theirs, "mock.json"),
        join(sharedHere, "..", OTHER_WS, "mocks", "multi-repo", "v1.html"),
        join(sharedHere, "mocks", "theirs", "v1.html"),
        join(theirsThere, "v1.html"),
      ];
      for (const caller of [ORCHESTRATOR, WORKER]) {
        for (const path of named) {
          expect(yield* refusal(askedMock(caller, path))).toMatch(OUTSIDE);
          expect(yield* refusal(showMock(caller, path))).toMatch(OUTSIDE);
        }
      }
      expect(shown).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );
});
