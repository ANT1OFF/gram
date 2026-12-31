import { describe, expect, it } from "@effect/vitest";
import {
  type FileImage,
  type FsFile,
  HostId,
  HostUnavailable,
  InvalidState,
  isPreviewFilesUrl,
  type WorkspaceId,
} from "@gram/contracts";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitPlatformTest } from "../../git/platform.ts";
import { ServerConfig } from "../../config.ts";
import { fileReadsOn, type HostFileReads, type OutsideAllowed } from "../../host/file-reads.ts";
import { filesOn, type HostFiles } from "../../host/files.ts";
import { PreviewFiles } from "../../preview/files.ts";
import { REMOTE_PART_DEADLINE } from "../../embedding/reply-files.ts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeSharedFolders, SharedFolders } from "../../shared/shared-folders.ts";
import { WorkerHosts, type WorkerHost } from "../../host/worker-host.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { makeRuntimeTestLayer } from "../../runtime/test-harness.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { editorHandlers } from "./editor.ts";
import { fsHandlers } from "./fs.ts";

/** A call to a machine that says it was asked, then never answers. */
const hang = (asked: Deferred.Deferred<void>) => () =>
  Effect.andThen(Deferred.succeed(asked, undefined), Effect.never);

const TestLayer = Layer.merge(makeRuntimeTestLayer(), gitPlatformTest());

const MACHINE = HostId.make("box");
const MAIN_CONTENT = "MAIN MACHINE CONTENT";
const REMOTE_CONTENT = "synthetic content on the joined machine";

/** What the joined machine's host was asked, in order. */
type Call = { readonly call: string; readonly path: string; readonly outside?: OutsideAllowed };

/**
 * A joined machine whose reads answer from its own (synthetic) disk and record what they were
 * asked; with `reads: false`, a host from a build that can't read files.
 */
const machineHost = (calls: Array<Call>, options: { readonly reads?: boolean } = {}) => {
  const file = (path: string, outside: OutsideAllowed): FsFile => {
    calls.push({ call: "file", path, outside });
    return {
      path,
      size: REMOTE_CONTENT.length,
      binary: false,
      tooLarge: false,
      content: REMOTE_CONTENT,
    };
  };
  const reads: HostFileReads = {
    scope: (path, roots) =>
      Effect.sync(() => {
        calls.push({ call: "scope", path });
        return path === "." ? roots[0]! : join(roots[0]!, path);
      }),
    file: (path, _roots, outside) => Effect.sync(() => file(path, outside)),
    image: (path, _roots, outside) =>
      Effect.sync((): FileImage => {
        calls.push({ call: "image", path, outside });
        return { path, mediaType: "image/png", size: 3, tooLarge: false, base64: "cG5n" };
      }),
    resolve: (paths, _roots, outside) =>
      Effect.sync(() => {
        calls.push({ call: "resolve", path: paths.join(",") });
        return {
          files: paths
            .filter((path) => !path.startsWith("/elsewhere") || outside.includes(path))
            .map((path) => ({ path, resolved: path })),
          unchecked: paths.filter(
            (path) => path.startsWith("/elsewhere") && !outside.includes(path),
          ),
        };
      }),
    vocabulary: () =>
      Effect.sync(() => {
        calls.push({ call: "vocabulary", path: "" });
        return { symbols: ["remoteSymbol"], files: [], branches: [] };
      }),
    fetch: () => Effect.die("not used here"),
  };
  const files: HostFiles = {
    list: (path) =>
      Effect.sync(() => {
        calls.push({ call: "list", path });
        return { path, entries: [], truncated: false };
      }),
    search: (root) =>
      Effect.sync(() => {
        calls.push({ call: "search", path: root });
        return { matches: [], truncated: false, total: 0 } as never;
      }),
    names: (root) =>
      Effect.sync(() => {
        calls.push({ call: "names", path: root });
        return { entries: [], truncated: false } as never;
      }),
  };
  return (local: WorkerHost): WorkerHost => ({
    ...local,
    id: MACHINE,
    name: "box",
    files,
    reads: options.reads === false ? undefined : reads,
  });
};

/**
 * A thread placed on the joined machine whose recorded checkout path also exists on this one,
 * holding a file of the same name: what this machine reads there is never the thread's.
 */
const remoteThread = Effect.gen(function* () {
  const here = realpathSync(mkdtempSync(join(tmpdir(), "gram-coincident-")));
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(here, { recursive: true })));
  writeFileSync(join(here, "report.txt"), MAIN_CONTENT);
  const runtimes = yield* ThreadRuntimes;
  const store = yield* ThreadStore;
  const created = yield* runtimes.create({
    deferOpen: true,
    projectRoot: here,
    checkout: { kind: "main", path: here },
  });
  const thread = yield* store.insertThread({
    ...created,
    checkout: { kind: "worktree", path: here, branch: "work", hostId: MACHINE },
  });
  return { here, threadId: thread.id };
});

/** `fsHandlers` over a `WorkerHosts` with the joined machine, online or not. */
const handlersWith = (calls: Array<Call>, options: { reads?: boolean; offline?: boolean } = {}) =>
  Effect.gen(function* () {
    const local = (yield* WorkerHosts).local;
    const hosts = WorkerHosts.fromHosts(
      local,
      options.offline ? [] : [machineHost(calls, options)(local)],
      (id) => Effect.fail(new HostUnavailable({ hostId: id, message: "That machine is offline." })),
    );
    return yield* Effect.provideService(fsHandlers, WorkerHosts, hosts);
  });

describe("a joined machine's thread's files", () => {
  it.effect("are read on that machine, never at the same path on this one", () =>
    Effect.gen(function* () {
      const { here, threadId } = yield* remoteThread;
      const calls: Array<Call> = [];
      const handlers = yield* handlersWith(calls);
      // Before this change this returned MAIN MACHINE CONTENT, read from this disk.
      const file = yield* handlers["fs.file"]({ path: "report.txt", threadId });
      expect(file.content).toBe(REMOTE_CONTENT);
      // Relative, so never outside the folders: the transcript isn't asked.
      expect(calls).toEqual([
        {
          call: "file",
          path: "report.txt",
          outside: { allowed: false, refusal: expect.any(String) },
        },
      ]);

      const image = yield* handlers["fs.image"]({ path: join(here, "shot.png"), threadId });
      expect(image.base64).toBe("cG5n");
      const markdown = yield* handlers["fs.preview"]({ path: "notes.md", threadId });
      expect(markdown).toEqual({ kind: "markdown", path: "notes.md", content: REMOTE_CONTENT });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("list, search and names scope the path on that machine", () =>
    Effect.gen(function* () {
      const { here, threadId } = yield* remoteThread;
      const calls: Array<Call> = [];
      const handlers = yield* handlersWith(calls);
      yield* handlers["fs.list"]({ path: "src", threadId });
      yield* handlers["fs.search"]({ threadId, query: "x" });
      yield* handlers["fs.files"]({ threadId });
      expect(calls.map(({ call, path }) => `${call} ${path}`)).toEqual([
        "scope src",
        `list ${join(here, "src")}`,
        "scope .",
        `search ${here}`,
        "scope .",
        `names ${here}`,
      ]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("search and list the names of another of its checkouts, and of no other folder", () =>
    Effect.gen(function* () {
      const { here, threadId } = yield* remoteThread;
      const store = yield* ThreadStore;
      const extra = "/work/web";
      yield* store.updateThread(threadId, (thread) => ({
        ...thread,
        extraCheckouts: [{ kind: "worktree", path: extra, branch: "work", hostId: MACHINE }],
      }));
      const asked: Array<string> = [];
      const local = (yield* WorkerHosts).local;
      const box = machineHost([])(local);
      const hosts = WorkerHosts.fromHosts(
        local,
        [
          {
            ...box,
            reads: {
              ...box.reads!,
              scope: (path, roots) =>
                Effect.sync(() => {
                  asked.push(`scope ${path} in ${roots.join(" ")}`);
                  return path === "." ? roots[0]! : path;
                }),
            },
            files: {
              ...box.files,
              search: (root) =>
                Effect.sync(() => {
                  asked.push(`search ${root}`);
                  return { matches: [] };
                }),
              names: (root) =>
                Effect.sync(() => {
                  asked.push(`names ${root}`);
                  return { entries: [], truncated: false };
                }),
            },
          },
        ],
        (id) => Effect.fail(new HostUnavailable({ hostId: id, message: "offline" })),
      );
      const handlers = yield* Effect.provideService(fsHandlers, WorkerHosts, hosts);
      yield* handlers["fs.search"]({ threadId, root: extra, query: "x" });
      yield* handlers["fs.files"]({ threadId, path: extra });
      expect(asked).toEqual([
        `scope . in ${extra}`,
        `search ${extra}`,
        `scope ${extra} in ${here} ${extra}`,
        `names ${extra}`,
      ]);
      // A folder in a checkout may have a git configuration of its own, so none is searched alone.
      for (const root of [join(here, "vendor"), "/work", "."]) {
        const refused = yield* handlers["fs.search"]({ threadId, root, query: "x" }).pipe(
          Effect.flip,
        );
        expect(refused.message).toContain("isn't one of this thread's folders");
      }
      expect(asked).toHaveLength(4);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("ask the transcript about a path outside the folders, and let the host check it", () =>
    Effect.gen(function* () {
      const { threadId } = yield* remoteThread;
      const calls: Array<Call> = [];
      const handlers = yield* handlersWith(calls);
      yield* handlers["fs.file"]({ path: "/elsewhere/notes.txt", threadId });
      // Nothing in the transcript names it, so the host is told it isn't allowed.
      expect(calls.at(-1)?.outside?.allowed).toBe(false);
      const resolved = yield* handlers["fs.resolve"]({
        threadId,
        paths: ["src/a.ts", "/elsewhere/b.ts"],
      });
      expect(resolved.files).toEqual([{ path: "src/a.ts", resolved: "src/a.ts" }]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("are refused, naming the machine, when its host can't read them", () =>
    Effect.gen(function* () {
      const { threadId } = yield* remoteThread;
      const calls: Array<Call> = [];
      const old = yield* handlersWith(calls, { reads: false });
      const refused = yield* old["fs.file"]({ path: "report.txt", threadId }).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(InvalidState);
      expect(refused.message).toContain("gram-host on box is older");
      expect(refused.message).not.toContain(MAIN_CONTENT);
      const listing = yield* old["fs.list"]({ path: ".", threadId }).pipe(Effect.flip);
      expect(listing.message).toContain("gram-host on box is older");

      const offline = yield* handlersWith(calls, { offline: true });
      const away = yield* offline["fs.file"]({ path: "report.txt", threadId }).pipe(Effect.flip);
      expect(away.message).toContain("can't be reached now");
      // Dictation keeps the thread titles while the machine is away.
      const vocabulary = yield* offline["fs.vocabulary"]({ threadId });
      expect(vocabulary.terms.some((term) => term.kind === "symbol")).toBe(false);
      expect(calls).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("preview an HTML page from a copy of its folder here, but never open an editor", () =>
    Effect.gen(function* () {
      const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "gram-remote-preview-")));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
      const { here, threadId } = yield* remoteThread;
      mkdirSync(join(here, "mock", "kit"), { recursive: true });
      writeFileSync(join(here, "mock", "v1.html"), '<script src="kit/kit.js"></script>');
      writeFileSync(join(here, "mock", "kit", "kit.js"), "/* kit */");
      const proc = yield* Proc;
      const local = (yield* WorkerHosts).local;
      const box: WorkerHost = {
        ...local,
        id: MACHINE,
        name: "box",
        reads: fileReadsOn(proc),
        files: filesOn(proc),
      };
      const hosts = WorkerHosts.fromHosts(local, [box], (id) =>
        Effect.fail(new HostUnavailable({ hostId: id, message: "offline" })),
      );
      const config = { ...(yield* ServerConfig), dataDir };
      const handlers = yield* fsHandlers.pipe(
        Effect.provideService(WorkerHosts, hosts),
        Effect.provideService(ServerConfig, config),
        Effect.provide(yield* Layer.build(PreviewFiles.layer)),
      );
      // Before this change: "Gram can't preview HTML from box yet".
      const page = yield* handlers["fs.preview"]({ path: "mock/v1.html", threadId });
      expect(page.kind).toBe("html");
      const url = "url" in page ? page.url : "";
      expect(isPreviewFilesUrl(url)).toBe(true);
      const kit = yield* Effect.promise(() => fetch(new URL("kit/kit.js", url)));
      expect(yield* Effect.promise(() => kit.text())).toBe("/* kit */");
      // A path outside the thread's folders on that machine is refused there.
      const outside = yield* handlers["fs.preview"]({ path: "../elsewhere.html", threadId }).pipe(
        Effect.flip,
      );
      expect(outside.message).not.toContain("kit");

      const editor = yield* editorHandlers;
      const opened = yield* editor["editor.open"]({ path: "report.txt", threadId }).pipe(
        Effect.flip,
      );
      expect(opened.message).toContain(
        "Gram opens files in an editor or file manager only on this machine",
      );
      const revealed = yield* editor["fs.reveal"]({ path: "report.txt", threadId }).pipe(
        Effect.flip,
      );
      expect(revealed).toBeInstanceOf(InvalidState);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("read the workspace's shared folder here, a mock page in it included", () =>
    Effect.gen(function* () {
      const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "gram-shared-preview-")));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
      const { threadId } = yield* remoteThread;
      const store = yield* ThreadStore;
      yield* store.updateThread(threadId, (thread) => ({
        ...thread,
        workspaceId: "ws-1" as WorkspaceId,
      }));
      const shared = join(dataDir, "shared", "ws-1", "mocks");
      mkdirSync(shared, { recursive: true });
      writeFileSync(join(shared, "v1.html"), "<!doctype html>");
      writeFileSync(join(shared, "shot.png"), "png");
      const calls: Array<Call> = [];
      const local = (yield* WorkerHosts).local;
      const hosts = WorkerHosts.fromHosts(local, [machineHost(calls)(local)], (id) =>
        Effect.fail(new HostUnavailable({ hostId: id, message: "offline" })),
      );
      const folders = yield* makeSharedFolders(dataDir, hosts);
      const config = { ...(yield* ServerConfig), dataDir };
      const handlers = yield* fsHandlers.pipe(
        Effect.provideService(WorkerHosts, hosts),
        Effect.provideService(ServerConfig, config),
        Effect.provideService(SharedFolders, folders),
        Effect.provide(yield* Layer.build(PreviewFiles.layer)),
      );
      // Before this change: show_mock and the card refused it, as outside the thread's folders.
      const page = yield* handlers["fs.preview"]({ path: join(shared, "v1.html"), threadId });
      expect(page.kind).toBe("html");
      expect(isPreviewFilesUrl("url" in page ? page.url : "")).toBe(true);
      const image = yield* handlers["fs.image"]({ path: join(shared, "shot.png"), threadId });
      expect(image.base64).toBe("cG5n");
      // Read here, never asked of the thread's machine.
      expect(calls).toEqual([]);
      const secret = join(dataDir, "shared", "ws-1", ".env");
      writeFileSync(secret, "TOKEN=synthetic");
      const refused = yield* handlers["fs.file"]({ path: secret, threadId }).pipe(Effect.flip);
      expect(refused.message).toContain("may hold credentials");
      // A page in a stage (a reserved, hidden folder) isn't granted, by its own name or through a
      // visible link, so its hidden siblings are never served.
      const stage = join(dataDir, "shared", "ws-1", "attachments", ".gram-copy-x", "leaf");
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, "v1.html"), "<!doctype html>");
      writeFileSync(join(stage, "hidden.txt"), "staged, not yet anyone's");
      symlinkSync(join(stage, "v1.html"), join(shared, "staged.html"));
      for (const path of [join(stage, "v1.html"), join(shared, "staged.html")]) {
        const hidden = yield* handlers["fs.preview"]({ path, threadId }).pipe(Effect.flip);
        expect(hidden.message).toMatch(/isn't where it may be read from/);
      }
      // A plain name linked to it, and one linked into another workspace's folder: what each
      // really is is checked on the file opened, not only the name given.
      symlinkSync(secret, join(shared, "notes.txt"));
      const alias = yield* handlers["fs.file"]({ path: join(shared, "notes.txt"), threadId }).pipe(
        Effect.flip,
      );
      expect(alias.message).toContain("may hold credentials");
      const sibling = join(dataDir, "shared", "ws-2");
      mkdirSync(sibling, { recursive: true });
      writeFileSync(join(sibling, "plan.md"), "another workspace's plan");
      symlinkSync(join(sibling, "plan.md"), join(shared, "plan.md"));
      const across = yield* handlers["fs.file"]({ path: join(shared, "plan.md"), threadId }).pipe(
        Effect.flip,
      );
      expect(across.message).not.toContain("another workspace");
      expect(across).toBeInstanceOf(InvalidState);
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("read the vocabulary where the checkout is", () =>
    Effect.gen(function* () {
      const { threadId } = yield* remoteThread;
      const calls: Array<Call> = [];
      const handlers = yield* handlersWith(calls);
      const vocabulary = yield* handlers["fs.vocabulary"]({ threadId });
      expect(vocabulary.terms).toContainEqual({ term: "remoteSymbol", kind: "symbol" });
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );

  it.effect("answer, or give up, at a deadline when the machine stalls", () =>
    Effect.gen(function* () {
      const dataDir = realpathSync(mkdtempSync(join(tmpdir(), "gram-stalled-machine-")));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dataDir, { recursive: true })));
      const { here, threadId } = yield* remoteThread;
      const store = yield* ThreadStore;
      yield* store.updateThread(threadId, (thread) => ({
        ...thread,
        workspaceId: "ws-1" as WorkspaceId,
      }));
      const calls: Array<Call> = [];
      const local = (yield* WorkerHosts).local;
      const answering = machineHost(calls)(local);
      // It answers file reads, but never where its shared-folder mirror is, nor any scope.
      const opened = yield* Deferred.make<void>();
      const scoped = yield* Deferred.make<void>();
      const stalled: WorkerHost = {
        ...answering,
        reads: { ...answering.reads!, scope: hang(scoped) },
        shared: { open: hang(opened) } as unknown as WorkerHost["shared"],
      };
      const hosts = WorkerHosts.fromHosts(local, [stalled], (id) =>
        Effect.fail(new HostUnavailable({ hostId: id, message: "offline" })),
      );
      const folders = yield* makeSharedFolders(dataDir, hosts);
      const config = { ...(yield* ServerConfig), dataDir };
      const handlers = yield* fsHandlers.pipe(
        Effect.provideService(WorkerHosts, hosts),
        Effect.provideService(ServerConfig, config),
        Effect.provideService(SharedFolders, folders),
        Effect.provide(yield* Layer.build(PreviewFiles.layer)),
      );
      const read = yield* Effect.forkScoped(
        handlers["fs.file"]({ path: join(here, "report.txt"), threadId }),
      );
      const page = yield* Effect.forkScoped(
        handlers["fs.preview"]({ path: "mock/v1.html", threadId }).pipe(Effect.flip),
      );
      yield* Deferred.await(opened);
      yield* Deferred.await(scoped);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(REMOTE_PART_DEADLINE);
      // The absolute read goes on without the mirror's path, and is read on the machine.
      expect((yield* Fiber.join(read)).content).toBe(REMOTE_CONTENT);
      // The page's scope never came: refused, rather than waiting for ever.
      expect((yield* Fiber.join(page)).message).toMatch(
        /didn't answer about mock\/v1.html in time/,
      );
    }).pipe(Effect.scoped, Effect.provide(TestLayer)),
  );
});
