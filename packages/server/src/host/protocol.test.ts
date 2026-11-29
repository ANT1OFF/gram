import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  HOST_PROTOCOL_OLDEST,
  HOST_PROTOCOL_VERSION,
  HostId,
  LOCAL_HOST_ID,
  type ThreadId,
} from "@gram/contracts";
import { HostCapability, HostHello, hostServes } from "@gram/contracts/host";
import { type GitStateChange, Proc, ProcLive, Worktrees, WorktreesLive } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { attachmentsOnHost, fileReadsOn } from "./file-reads.ts";
import { filesOn } from "./files.ts";
import { reposOn } from "./repos.ts";
import { gitOn } from "./git.ts";
import { terminalsOnHost } from "./terminals.ts";
import { threadPlacesOnHost } from "./thread-places.ts";
import {
  connectHost,
  helloMismatch,
  HOST_FEATURES,
  HOST_SERVES,
  serveHost,
  type HostService,
} from "./protocol.ts";
import { scanFromWire, scanToWire } from "./port-scan-wire.ts";
import type { PortScan } from "../ports/scan.ts";
import { makeRepo, removeDir, tempDir, write } from "../git/test-repo.ts";
import { noAgents, sessionsOnHost } from "./sessions.ts";
import { streamPair } from "./test-stream.ts";

/** Never cloned into here: the wire test asks only for a URL the host refuses. */
const REPOS = "/nonexistent/gram-host-repos";

const SCAN: PortScan = {
  listening: new Map([[41, [5173, 5174]]]),
  children: new Map([[1, [41]]]),
  processes: new Map([
    [1, { pid: 1, ppid: 0, command: "zsh" }],
    [41, { pid: 41, ppid: 1, pgid: 41, tpgid: 41, command: "vite" }],
  ]),
};

/** A hello from this build's host; `features: undefined` is one from before features were sent. */
type HelloOverrides = Partial<Omit<HostHello, "features">> & {
  readonly features?: HostHello["features"] | undefined;
};

const hello = (overrides: HelloOverrides = {}): HostHello => {
  const { features, ...rest } = {
    protocol: HOST_PROTOCOL_VERSION,
    hostId: LOCAL_HOST_ID,
    capabilities: HOST_SERVES,
    features: HOST_FEATURES as HostHello["features"] | undefined,
    platform: process.platform,
    pid: 4242,
    ...overrides,
  };
  return features === undefined ? rest : { ...rest, features };
};

/** A host served on one end of a fresh stream, and the control plane's connection to it. */
const connected = (
  overrides: HelloOverrides = {},
  extra: Partial<HostService> = {},
  attached: string = mkdtempSync(join(tmpdir(), "gram-host-attached-")),
) =>
  Effect.gen(function* () {
    const { host, control } = yield* streamPair;
    const service: HostService = {
      hello: hello(overrides),
      files: filesOn(yield* Proc),
      reads: fileReadsOn(yield* Proc),
      attachments: yield* attachmentsOnHost(attached),
      repos: reposOn(yield* Proc, REPOS),
      worktrees: yield* Worktrees,
      git: gitOn(yield* Proc),
      terminals: yield* terminalsOnHost,
      sessions: yield* sessionsOnHost(noAgents),
      scan: Effect.succeed(SCAN),
      ...extra,
    };
    yield* Effect.forkScoped(
      serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(host)), service),
    );
    return yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
  });

describe("host protocol", () => {
  it("carries a port scan across the wire unchanged", () => {
    const back = scanFromWire(scanToWire(SCAN));
    expect([...back.listening]).toEqual([...SCAN.listening]);
    expect([...back.children]).toEqual([...SCAN.children]);
    expect([...back.processes!]).toEqual([...SCAN.processes!]);
  });

  it.effect("says hello, then lists a folder and scans ports through the host", () =>
    Effect.gen(function* () {
      const dir = mkdtempSync(join(tmpdir(), "gram-host-files-"));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
      writeFileSync(join(dir, "notes.md"), "# hello host\n");
      const host = yield* connected();
      expect(host.hello).toMatchObject({ protocol: HOST_PROTOCOL_VERSION, pid: 4242 });
      const listing = yield* host.files.list(dir, { showHidden: false, limit: 10 });
      expect(listing.entries.map((entry) => entry.name)).toEqual(["notes.md"]);
      const scan = yield* host.scan;
      expect(scan.listening.get(41)).toEqual([5173, 5174]);
      expect(scan.processes?.get(41)?.command).toBe("vite");
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("carries what the machine can run, and reads a host that can't say as unknown", () =>
    Effect.gen(function* () {
      const status = {
        claudeSignIn: "notSignedIn" as const,
        tools: [
          { tool: "claude" as const, found: true, version: "2.1.319" },
          { tool: "git" as const, found: false },
        ],
      };
      const signedOut = yield* connected({}, { status: Effect.succeed(status) });
      expect(yield* signedOut.status!).toEqual(status);
      // A host without the check, and one whose check dies.
      expect(yield* (yield* connected()).status!).toEqual({ claudeSignIn: "unknown", tools: [] });
      const dying = yield* connected({}, { status: Effect.die("claude crashed") });
      expect(yield* dying.status!).toEqual({ claudeSignIn: "unknown", tools: [] });
      // A defect in a handler would break the whole stream: the host keeps answering.
      expect(dying.gone()).toBe(false);
      expect((yield* dying.scan).listening.get(41)).toEqual([5173, 5174]);
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("keeps a host's refusal as the Files panel's own error, with its message", () =>
    Effect.gen(function* () {
      const host = yield* connected();
      const missing = yield* host.files
        .list("/nonexistent/gram-host-test", { showHidden: false, limit: 10 })
        .pipe(Effect.flip);
      expect(missing._tag).toBe("NotFound");
      const empty = yield* host.files
        .search(tmpdir(), "  ", { offset: 0, limit: 10 })
        .pipe(Effect.flip);
      expect(empty).toMatchObject({
        _tag: "InvalidState",
        message: "Enter something to search for",
      });
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("connects a host that sends its release and one built before it did", () =>
    Effect.gen(function* () {
      expect((yield* connected({ release: "1.15.2" })).hello.release).toBe("1.15.2");
      expect((yield* connected()).hello).not.toHaveProperty("release");
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it("keeps a hello with a release readable by a build from before it was sent", () => {
    // `HostHello` as 1.14.0 to 1.15.1 had it, which read every hello since.
    const Before = Schema.Struct({
      protocol: Schema.Int,
      hostId: HostId,
      capabilities: Schema.Array(HostCapability),
      platform: Schema.String,
      pid: Schema.Int,
    });
    const before = hello({ features: undefined });
    const now = Schema.encodeSync(HostHello)(hello({ release: "1.15.2" }));
    expect(Schema.decodeUnknownSync(Before)(now)).toEqual(before);
    expect(Schema.decodeUnknownSync(HostHello)(Schema.encodeSync(Before)(before))).toEqual(before);
    // Same protocol and everything this build needs: compatible, whatever the release.
    expect(helloMismatch(hello({ release: "1.14.0" }))).toBeUndefined();
    // Any protocol version from the oldest this build talks to up to its own, and no other.
    expect(helloMismatch(hello({ protocol: HOST_PROTOCOL_OLDEST }))).toBeUndefined();
    expect(helloMismatch(hello({ protocol: HOST_PROTOCOL_OLDEST - 1 }))).toEqual({
      kind: "protocol",
    });
    expect(helloMismatch(hello({ protocol: HOST_PROTOCOL_VERSION + 1 }))).toEqual({
      kind: "protocol",
    });
    expect(helloMismatch(hello({ capabilities: ["files"] }))).toMatchObject({
      kind: "capabilities",
      missing: expect.arrayContaining(["sessions"]),
    });
  });

  it("says a hello the last release's control plane reads, whatever this build's host can do", () => {
    // `HostHello` as 1.19.0 has it: its list of capabilities is closed, so one name it doesn't
    // know and the whole hello is refused.
    const Released = Schema.Struct({
      protocol: Schema.Int,
      hostId: HostId,
      capabilities: Schema.Array(
        Schema.Literals([
          "files",
          "ports",
          "worktrees",
          "git",
          "terminals",
          "sessions",
          "repos",
          "deliveries",
          "file-reads",
          "attachments",
          "checks",
          "repo-identity",
          "update",
          "folders",
        ]),
      ),
      platform: Schema.String,
      pid: Schema.Int,
      release: Schema.optionalKey(Schema.String),
    });
    const said = Schema.encodeSync(HostHello)(
      hello({ capabilities: [...HOST_SERVES, "update"], features: HOST_FEATURES }),
    );
    expect(Schema.decodeUnknownSync(Released)(said).capabilities).toEqual([
      ...HOST_SERVES,
      "update",
    ]);
    // What a released control plane can't name travels as a feature, never as a capability.
    expect(HOST_FEATURES.length).toBeGreaterThan(0);
  });

  it.effect("connects a host of the last release, and one naming a feature this build lacks", () =>
    Effect.gen(function* () {
      const old = yield* connected({ features: undefined });
      expect(old.hello).not.toHaveProperty("features");
      expect(old.files).toBeDefined();
      expect(old.threadPlaces).toBeUndefined();
      const later = yield* connected({ features: [...HOST_FEATURES, "something-later"] });
      expect(hostServes(later.hello, "thread-places")).toBe(true);
      expect(later.threadPlaces).toBeDefined();
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("refuses a host on another protocol version", () =>
    Effect.gen(function* () {
      const error = yield* connected({ protocol: HOST_PROTOCOL_VERSION + 1 }).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "HostUnavailable" });
      expect(error.message).toContain(`protocol ${HOST_PROTOCOL_VERSION + 1}`);
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("refuses a host that doesn't serve what this build needs", () =>
    Effect.gen(function* () {
      const error = yield* connected({ capabilities: ["files"] }).pipe(Effect.flip);
      expect(error.message).toContain("doesn't serve ports");
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("refuses a host that answers as another machine", () =>
    Effect.gen(function* () {
      const error = yield* connected({ hostId: HostId.make("tower") }).pipe(Effect.flip);
      expect(error.message).toContain('answered as "tower"');
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("creates, lists and removes a worktree through the host", () =>
    Effect.gen(function* () {
      const tmp = tempDir();
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(tmp)));
      const repo = makeRepo(tmp);
      const host = yield* connected();
      const created = yield* host.worktrees.create({
        repoPath: repo,
        branch: "feature/host",
        openCheckouts: [],
      });
      expect(created).toMatchObject({ reused: false, checkout: { branch: "feature/host" } });
      const listed = yield* host.worktrees.list(repo, { openCheckouts: [created.checkout.path] });
      const entry = listed.worktrees.find((w) => w.branch === "feature/host");
      expect(entry).toMatchObject({ isMain: false, isOpen: true });
      // No `origin` here, so nothing to base on but the current HEAD.
      expect(yield* host.worktrees.baseBranches(repo)).toMatchObject({ branches: [] });
      const inUse = yield* host.worktrees
        .remove({
          repoPath: repo,
          worktreeDir: created.checkout.path,
          openCheckouts: [created.checkout.path],
        })
        .pipe(Effect.flip);
      expect(inUse).toMatchObject({ _tag: "WorktreeError", reason: "conflict", dirty: false });
      write(join(created.checkout.path, "wip.txt"), "uncommitted\n");
      const dirty = yield* host.worktrees
        .remove({ repoPath: repo, worktreeDir: created.checkout.path, openCheckouts: [] })
        .pipe(Effect.flip);
      expect(dirty).toMatchObject({ _tag: "WorktreeError", dirty: true });
      expect(yield* host.worktrees.pendingPermissions(repo, created.checkout.path)).toEqual([]);
      yield* host.worktrees.remove({
        repoPath: repo,
        worktreeDir: created.checkout.path,
        force: true,
        openCheckouts: [],
      });
      const restored = yield* host.worktrees.restore({
        repoPath: repo,
        worktreeDir: created.checkout.path,
        branch: "feature/host",
        openCheckouts: [],
      });
      expect(restored).toEqual({ kind: "restored", source: "local" });
      yield* host.worktrees.remove({
        repoPath: repo,
        worktreeDir: created.checkout.path,
        force: true,
        openCheckouts: [],
      });
      const after = yield* host.worktrees.list(repo, { openCheckouts: [] });
      expect(after.worktrees.map((w) => w.branch)).not.toContain("feature/host");
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("keeps a refused worktree request as the worktree layer's own error", () =>
    Effect.gen(function* () {
      const tmp = tempDir();
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(tmp)));
      const repo = makeRepo(tmp);
      const host = yield* connected();
      const error = yield* host.worktrees
        .create({ repoPath: repo, branch: "  ", openCheckouts: [] })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "WorktreeError",
        reason: "invalidRequest",
        message: "branch must be a valid git branch name",
      });
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect("keeps a refused clone as the worktree layer's own error", () =>
    Effect.gen(function* () {
      const host = yield* connected();
      const error = yield* host.repos.ensure("file:///etc").pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "WorktreeError", reason: "invalidRequest" });
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.effect(
    "says what a worker's worktree is through a host that can, and not one that can't",
    () =>
      Effect.gen(function* () {
        const tmp = tempDir();
        yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(tmp)));
        const repo = makeRepo(tmp);
        const host = yield* connected();
        expect(yield* host.repos.identify!(repo, repo)).toEqual({ ofClone: true, branch: "main" });
        const old = yield* connected({
          capabilities: HOST_SERVES.filter((c) => c !== "repo-identity"),
        });
        expect(old.repos.identify).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );

  it.live("reads and watches a checkout's git state through the host", () =>
    Effect.gen(function* () {
      const tmp = tempDir();
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(tmp)));
      const repo = makeRepo(tmp);
      const host = yield* connected();
      const state = yield* host.git.local(repo);
      expect(state).toMatchObject({ repo: true, branch: "main", changedFiles: 0 });
      expect(yield* host.git.present(repo)).toBe(true);
      expect(yield* host.git.present(join(tmp, "gone"))).toBe(false);
      const changes = yield* Queue.unbounded<GitStateChange>();
      yield* host.git.watch([repo], { debounceMs: 100, cooldownMs: 300 }).pipe(
        Stream.runForEach((change) => Queue.offer(changes, change)),
        Effect.forkScoped,
      );
      const initial = yield* Queue.take(changes).pipe(Effect.timeout("15 seconds"));
      expect(initial).toMatchObject({ path: repo, state: { changedFiles: 0 } });
      write(join(repo, "tracked.txt"), "changed\n");
      const edited = yield* Queue.take(changes).pipe(Effect.timeout("20 seconds"));
      expect(edited).toMatchObject({ path: repo, state: { changedFiles: 1, branch: "main" } });
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );
});

describe("a host stopped from its own side", () => {
  // On Linux, destroying a Unix stream with data unread resets it, and a peer whose listeners
  // were gone threw an uncaught ECONNRESET: ten of them failed CI's test job at #346's first head.
  it.live("leaves a plain stream to its owner, and runs the owner's close first", () =>
    Effect.gen(function* () {
      const { host, control } = yield* streamPair;
      const order: Array<string> = [];
      const service = {
        hello: hello(),
        files: filesOn(yield* Proc),
        reads: fileReadsOn(yield* Proc),
        attachments: yield* attachmentsOnHost(mkdtempSync(join(tmpdir(), "gram-host-attached-"))),
        repos: reposOn(yield* Proc, REPOS),
        worktrees: yield* Worktrees,
        git: gitOn(yield* Proc),
        terminals: yield* terminalsOnHost,
        sessions: yield* sessionsOnHost(noAgents),
        scan: Effect.succeed(SCAN),
      } satisfies HostService;
      const plain = yield* Effect.forkScoped(
        serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(host)), service),
      );
      const connection = yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(control)));
      expect(connection.hello.pid).toBe(4242);
      yield* Fiber.interrupt(plain);
      // Before this change the stop destroyed it, which is what reset it under its peer.
      expect(host.destroyed).toBe(false);

      const second = yield* streamPair;
      const owned = yield* Effect.forkScoped(
        serveHost(yield* NodeSocket.fromDuplex(Effect.succeed(second.host)), service, {
          closeFirst: Effect.sync(() => void order.push("closed first")),
        }),
      );
      yield* connectHost(yield* NodeSocket.fromDuplex(Effect.succeed(second.control)));
      yield* Fiber.interrupt(owned);
      expect(order).toEqual(["closed first"]);
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );
});

/** The error `exit` failed with, or `undefined` for a success or an interruption. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined;

describe("a host whose calls it interrupted itself", () => {
  // A host built before it closed its socket first (1.17.0 and older) ends a session's events as
  // interrupted when it shuts down in order. Over the connection still up, that read as the
  // session's own end, so a restart failed the turn instead of resuming it after the redial.
  it.live("reads as gone, so a session waits for the redial", () =>
    Effect.gen(function* () {
      const sessions = yield* sessionsOnHost(noAgents);
      const host = yield* connected(
        {},
        {
          sessions: {
            ...sessions,
            events: () => Stream.fromEffect(Effect.interrupt),
            deliver: () => Effect.interrupt,
          },
        },
      );
      const events = yield* Effect.exit(Stream.runCollect(host.sessions.events("h", 0)));
      expect(failureOf(events)).toMatchObject({ _tag: "HostUnavailable" });
      // A call it interrupted fails as one the host didn't answer, rather than interrupt its caller.
      const sent = yield* Effect.exit(host.sessions.send("h", { text: "hi" }, { deliveryId: "d" }));
      expect(failureOf(sent)).toMatchObject({ _tag: "HostFailed" });
      // The connection itself stands: its socket says whether the host went.
      expect(host.gone()).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)))),
  );
});

const onHost = Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)));
const NOT_VOUCHED = { allowed: false, refusal: "is outside this thread's folder" };

/** A checkout on the host, a file outside it, and a link from inside it to that file. */
const hostFolders = Effect.gen(function* () {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-host-reads-")));
  yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(dir, { recursive: true })));
  const checkout = join(dir, "checkout");
  mkdirSync(join(checkout, "src"), { recursive: true });
  writeFileSync(join(checkout, "src", "app.ts"), "export const onHost = 1;\n");
  writeFileSync(join(dir, "outside.txt"), "outside the checkout\n");
  writeFileSync(join(dir, ".git-credentials"), "synthetic-not-a-secret\n");
  symlinkSync(join(dir, "outside.txt"), join(checkout, "escape.txt"));
  return { dir, checkout };
});

describe("a joined machine's file reads", () => {
  it.effect("scope a path to the thread's folders on the host, links included", () =>
    Effect.gen(function* () {
      const { dir, checkout } = yield* hostFolders;
      const reads = (yield* connected()).reads!;
      expect(yield* reads.scope("src", [checkout])).toBe(join(checkout, "src"));
      const escape = yield* reads.scope("escape.txt", [checkout]).pipe(Effect.flip);
      expect(escape.message).toContain("outside this thread's folder");
      const up = yield* reads.scope("../outside.txt", [checkout]).pipe(Effect.flip);
      expect(up.message).toContain("outside this thread's folder");
      expect(yield* reads.scope(join(dir, "checkout", "src"), [checkout])).toBe(
        join(checkout, "src"),
      );
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("read a file in the folders, and outside them only as the transcript allows", () =>
    Effect.gen(function* () {
      const { dir, checkout } = yield* hostFolders;
      const reads = (yield* connected()).reads!;
      const file = yield* reads.file("src/app.ts", [checkout], NOT_VOUCHED, 1024);
      expect(file.content).toBe("export const onHost = 1;\n");
      const linked = yield* reads
        .file("escape.txt", [checkout], NOT_VOUCHED, 1024)
        .pipe(Effect.flip);
      expect(linked.message).toContain("outside this thread's folder");
      // `..` climbs out of the folder whether the path is relative or absolute.
      for (const climb of [
        "../outside.txt",
        "src/../../outside.txt",
        `${checkout}/../outside.txt`,
      ]) {
        const up = yield* reads.file(climb, [checkout], NOT_VOUCHED, 1024).pipe(Effect.flip);
        expect(up.message).toContain("outside this thread's folder");
      }
      const outside = join(dir, "outside.txt");
      const refused = yield* reads.file(outside, [checkout], NOT_VOUCHED, 1024).pipe(Effect.flip);
      expect(refused.message).toBe(`${outside} is outside this thread's folder`);
      const vouched = yield* reads.file(
        outside,
        [checkout],
        { ...NOT_VOUCHED, allowed: true },
        1024,
      );
      expect(vouched.content).toBe("outside the checkout\n");
      // A credential file stays refused, whatever the transcript says.
      const key = yield* reads
        .file(join(dir, ".git-credentials"), [checkout], { ...NOT_VOUCHED, allowed: true }, 1024)
        .pipe(Effect.flip);
      expect(key.message).toContain("may hold credentials");
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("resolve file links there, handing back the outside ones unchecked", () =>
    Effect.gen(function* () {
      const { dir, checkout } = yield* hostFolders;
      const reads = (yield* connected()).reads!;
      const outside = join(dir, "outside.txt");
      const first = yield* reads.resolve(["src/app.ts", outside], [checkout], []);
      expect(first.files).toEqual([
        { path: "src/app.ts", resolved: join(checkout, "src", "app.ts") },
      ]);
      expect(first.unchecked).toEqual([outside]);
      const second = yield* reads.resolve([outside], [checkout], [outside]);
      expect(second.files).toEqual([{ path: outside, resolved: outside }]);
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("fetch a regular file for send_file, within its size and never a credential", () =>
    Effect.gen(function* () {
      const { dir, checkout } = yield* hostFolders;
      const reads = (yield* connected()).reads!;
      const fetched = yield* reads.fetch("src/app.ts", checkout, 1024);
      expect(fetched.path).toBe(join(checkout, "src", "app.ts"));
      expect(Buffer.from(fetched.data, "base64").toString("utf8")).toBe(
        "export const onHost = 1;\n",
      );
      const large = yield* reads.fetch("src/app.ts", checkout, 4).pipe(Effect.flip);
      expect(large.message).toContain("is over the");
      const key = yield* reads
        .fetch(join(dir, ".git-credentials"), checkout, 1024)
        .pipe(Effect.flip);
      expect(key.message).toContain("may hold credentials");
      const folder = yield* reads.fetch("src", checkout, 1024).pipe(Effect.flip);
      expect(folder.message).toContain("Not a regular file");
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("read a thread's file in parts, scoped as a preview and never a credential", () =>
    Effect.gen(function* () {
      const { dir, checkout } = yield* hostFolders;
      const reads = (yield* connected()).reads!;
      const text = "export const onHost = 1;\n";
      const head = yield* reads.part!("src/app.ts", [checkout], NOT_VOUCHED, 0, 6);
      expect(head).toMatchObject({ path: join(checkout, "src", "app.ts"), size: text.length });
      expect(head.mtime).toBeGreaterThan(0);
      expect(Buffer.from(head.data, "base64").toString("utf8")).toBe("export");
      const rest = yield* reads.part!("src/app.ts", [checkout], NOT_VOUCHED, 6, 1024);
      expect(Buffer.from(rest.data, "base64").toString("utf8")).toBe(text.slice(6));
      expect(rest.mtime).toBe(head.mtime);
      // Past its end there is nothing, and the size still says so.
      const past = yield* reads.part!("src/app.ts", [checkout], NOT_VOUCHED, 4096, 16);
      expect(past).toMatchObject({ size: text.length, data: "" });

      const outside = join(dir, "outside.txt");
      const refused = yield* reads.part!(outside, [checkout], NOT_VOUCHED, 0, 16).pipe(Effect.flip);
      expect(refused.message).toContain("is outside this thread's folder");
      const vouched = yield* reads.part!(
        outside,
        [checkout],
        { ...NOT_VOUCHED, allowed: true },
        0,
        7,
      );
      expect(Buffer.from(vouched.data, "base64").toString("utf8")).toBe("outside");
      // A link out of the checkout, a credential file wherever it is, and a folder.
      const link = yield* reads.part!("escape.txt", [checkout], NOT_VOUCHED, 0, 16).pipe(
        Effect.flip,
      );
      expect(link.message).toContain("is outside this thread's folder");
      writeFileSync(join(checkout, ".git-credentials"), "synthetic-not-a-secret\n");
      for (const path of [join(dir, ".git-credentials"), ".git-credentials"]) {
        const key = yield* reads.part!(
          path,
          [checkout],
          { ...NOT_VOUCHED, allowed: true },
          0,
          16,
        ).pipe(Effect.flip);
        expect(key.message).toContain("may hold credentials");
      }
      const folder = yield* reads.part!("src", [checkout], NOT_VOUCHED, 0, 16).pipe(Effect.flip);
      expect(folder.message).toContain("Not a regular file");
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("offer no reads in parts on a host that doesn't name them", () =>
    Effect.gen(function* () {
      const old = yield* connected({
        features: HOST_FEATURES.filter((feature) => feature !== "file-parts"),
      });
      expect(old.reads).toBeDefined();
      expect(old.reads!.part).toBeUndefined();
      expect((yield* connected({ features: undefined })).reads!.part).toBeUndefined();
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("hold a session's attachments per thread, until the thread is gone", () =>
    Effect.gen(function* () {
      const attached = realpathSync(mkdtempSync(join(tmpdir(), "gram-host-attached-")));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(attached, { recursive: true })));
      const store = (yield* connected({}, {}, attached)).attachments!;
      const thread = "t-attached" as ThreadId;
      const data = Buffer.from("synthetic attachment").toString("base64");
      const { path } = yield* store.put(thread, "../../notes.txt", data);
      // Named only inside the thread's folder, whatever name it came with.
      expect(path.startsWith(join(attached, thread))).toBe(true);
      expect(readFileSync(path, "utf8")).toBe("synthetic attachment");
      expect(readdirSync(join(attached, thread))).toHaveLength(1);
      const escape = yield* store.put("../x" as ThreadId, "a.txt", data).pipe(Effect.flip);
      expect(escape.message).toContain("Not a thread id");
      const empty = yield* store.put(thread, "a.txt", "").pipe(Effect.flip);
      expect(empty.message).toContain("is empty");
      yield* store.remove(thread);
      expect(existsSync(join(attached, thread))).toBe(false);
    }).pipe(Effect.scoped, onHost),
  );

  it.effect("prune a thread's attachments nothing was added to for a week", () =>
    Effect.gen(function* () {
      const attached = realpathSync(mkdtempSync(join(tmpdir(), "gram-host-attached-")));
      yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(attached, { recursive: true })));
      mkdirSync(join(attached, "t-old"));
      mkdirSync(join(attached, "t-new"));
      const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      utimesSync(join(attached, "t-old"), old, old);
      yield* attachmentsOnHost(attached);
      expect(readdirSync(attached)).toEqual(["t-new"]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "make a profile thread's folder across the wire, and refuse what the host refuses",
    () =>
      Effect.gen(function* () {
        const clones = realpathSync(mkdtempSync(join(tmpdir(), "gram-host-clones-")));
        yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(clones, { recursive: true })));
        const places = (yield* connected(
          {},
          { threadPlaces: threadPlacesOnHost(yield* Proc, clones) },
        )).threadPlaces!;
        const thread = "t-profile" as ThreadId;
        const { path } = yield* places.make(thread, [{ path: "AGENTS.md", content: "rules\n" }]);
        expect(path).toBe(join(clones, ".threads", thread));
        expect(readFileSync(join(path, "AGENTS.md"), "utf8")).toBe("rules\n");
        // The host's own refusals arrive as they were worded there.
        const escape = yield* places
          .make("t-other" as ThreadId, [{ path: "../x", content: "x" }])
          .pipe(Effect.flip);
        expect(escape._tag).toBe("InvalidState");
        const elsewhere = yield* places
          .lay(tmpdir(), [{ path: "x.txt", content: "x" }])
          .pipe(Effect.flip);
        expect(elsewhere.message).toContain("only in a worktree of this machine's clones");
        yield* places.remove(thread);
        expect(existsSync(path)).toBe(false);
        // A host built without them is asked for none, and one that serves none refuses.
        const old = yield* connected({
          features: [],
        });
        expect(old.threadPlaces).toBeUndefined();
        const none = (yield* connected()).threadPlaces!;
        const refused = yield* none.make(thread, []).pipe(Effect.flip);
        expect(refused.message).toContain("makes no folders");
      }).pipe(Effect.scoped, onHost),
  );

  it.effect("are absent for a host from a build without them, which still connects", () =>
    Effect.gen(function* () {
      const old = yield* connected({
        capabilities: HOST_SERVES.filter((c) => c !== "file-reads" && c !== "attachments"),
      });
      expect(old.reads).toBeUndefined();
      expect(old.attachments).toBeUndefined();
      expect(old.files).toBeDefined();
    }).pipe(Effect.scoped, onHost),
  );
});
