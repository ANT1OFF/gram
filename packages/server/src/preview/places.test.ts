// A question's references and show_mock's mock, from a thread on this machine or another: read
// where the thread may read, the shared folder included, and from another machine copied into the
// shared folder through that machine's own contained reads, never anything outside its folders.
import { describe, expect, it } from "@effect/vitest";
import { Proc } from "@gram/git";
import * as Effect from "effect/Effect";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  linkSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { SHARED_ABSENT } from "@gram/contracts/server";
import { createHash } from "node:crypto";
import { gitPlatformTest } from "../git/platform.ts";
import { sharedTree } from "../shared/tree.ts";
import { fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { confineQuestionVisuals } from "./mocks.ts";
import { copyFromMachine, type PlacedMachine } from "./brought.ts";
import { STAGE_PREFIX } from "./copy-batch.ts";
import {
  BROUGHT_FOLDER,
  inCopyBatch,
  placedPath,
  reclaimAllStages,
  type ThreadPlaces,
} from "./places.ts";

/**
 * A worker's worktree on another machine (`there`, a folder standing in for its disk), its mirror
 * of the shared folder there, and this machine's shared folder (`here`).
 */
const setup = Effect.gen(function* () {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-places-")));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  );
  const worktree = join(dir, "there", "repo", ".worktrees", "feat-secret");
  const mock = join(worktree, "docs", "design", "mocks", "event-source-secret");
  mkdirSync(join(mock, "kit"), { recursive: true });
  mkdirSync(join(mock, "shots"), { recursive: true });
  writeFileSync(join(mock, "v1.html"), '<!doctype html><script src="kit/kit.js"></script>');
  writeFileSync(join(mock, "kit", "kit.js"), "/* kit */");
  writeFileSync(join(mock, "shots", "a-dark.png"), "png");
  writeFileSync(join(mock, "mock.json"), JSON.stringify({ title: "Secret", versions: [] }));
  writeFileSync(join(mock, ".env"), "TOKEN=synthetic");
  writeFileSync(join(worktree, "notes.md"), "# Notes");
  writeFileSync(join(dir, "there", "outside.png"), "png");
  const mirror = join(dir, "there", "shared", "ws-1");
  const here = join(dir, "here", "shared", "ws-1");
  mkdirSync(mirror, { recursive: true });
  mkdirSync(join(here, "notes"), { recursive: true });
  writeFileSync(join(here, "notes", "flow.png"), "png");
  const proc = yield* Proc;
  const synced: Array<string> = [];
  const shared = {
    here,
    there: mirror,
    inStep: Effect.sync(() => void synced.push("round")),
  };
  const remote: ThreadPlaces = {
    roots: [worktree],
    shared,
    machine: { name: "cachyos", reads: fileReadsOn(proc), files: filesOn(proc) },
    secrets: [],
  };
  const local: ThreadPlaces = {
    roots: [worktree],
    shared: { ...shared, there: undefined },
    machine: undefined,
    secrets: [],
  };
  return { dir, worktree, mock, mirror, here, remote, local, synced };
});

const filesIn = (dir: string): Array<string> =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? filesIn(join(dir, entry.name)) : [entry.name],
      )
    : [];

/** A question naming `refs`, placed in one batch and recorded by `record`. */
const askedThen = <B, F>(
  places: ThreadPlaces,
  refs: ReadonlyArray<string>,
  record: (placed: ReadonlyArray<string>) => Effect.Effect<B, F>,
  kept?: (recorded: B) => boolean,
) =>
  inCopyBatch(
    places,
    (batch) =>
      confineQuestionVisuals({ refs }, (path, want) => placedPath(places, path, want, batch)).pipe(
        Effect.map((placed) => placed.refs ?? []),
      ),
    record,
    kept,
  );

/** `askedThen`, recording nothing: the question's placed refs. */
const asked = (places: ThreadPlaces, refs: ReadonlyArray<string>) =>
  askedThen(places, refs, (placed) => Effect.succeed(placed));

const refusal = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("placedPath", () => {
  it.effect("brings a page on another machine into the shared folder, with its folder", () =>
    Effect.gen(function* () {
      const { here, mock, remote } = yield* setup;
      const page = yield* placedPath(remote, "docs/design/mocks/event-source-secret/v1.html");
      // In the shared folder here, so any device opens it, and the page's own files came along.
      expect(relative(here, page).split("/")[0]).toBe(BROUGHT_FOLDER);
      expect(readFileSync(page, "utf8")).toBe(readFileSync(join(mock, "v1.html"), "utf8"));
      const folder = join(page, "..");
      expect(readFileSync(join(folder, "kit", "kit.js"), "utf8")).toBe("/* kit */");
      expect(existsSync(join(folder, "shots", "a-dark.png"))).toBe(true);
      expect(existsSync(join(folder, ".env"))).toBe(false);
      // Asked again, it lands in the same place, with what the page is now.
      writeFileSync(join(mock, "v1.html"), "<!doctype html><p>v2");
      expect(yield* placedPath(remote, join(mock, "v1.html"))).toBe(page);
      expect(readFileSync(page, "utf8")).toBe("<!doctype html><p>v2");
      // Any other file comes alone.
      const notes = yield* placedPath(remote, "notes.md");
      expect(readFileSync(notes, "utf8")).toBe("# Notes");
      expect(relative(here, notes).split("/")).toHaveLength(3);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("writes nothing outside the copy for a name a host lists with `..` in it", () =>
    Effect.gen(function* () {
      const { here, mock, worktree, remote } = yield* setup;
      writeFileSync(join(worktree, "docs", "design", "mocks", "planted.txt"), "planted");
      const machine = remote.machine as Exclude<ThreadPlaces["machine"], string | undefined>;
      const lying: ThreadPlaces = {
        ...remote,
        machine: {
          ...machine,
          files: {
            ...machine.files,
            names: () =>
              Effect.succeed({
                entries: [
                  { path: "v1.html", kind: "file" as const },
                  { path: "../planted.txt", kind: "file" as const },
                ],
                truncated: false,
              }),
          },
        },
      };
      const page = yield* placedPath(lying, join(mock, "v1.html"));
      expect(existsSync(page)).toBe(true);
      // `mock/../planted.txt` is inside the worktree, so only the name check keeps it out.
      const brought = join(here, BROUGHT_FOLDER);
      const found = (dir: string): Array<string> =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
          entry.isDirectory() ? found(join(dir, entry.name)) : [entry.name],
        );
      expect(found(brought)).not.toContain("planted.txt");
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("refuses a path outside the thread's folders, or one that may hold credentials", () =>
    Effect.gen(function* () {
      const { dir, here, mock, remote, local } = yield* setup;
      const outside = join(dir, "there", "outside.png");
      for (const places of [remote, local]) {
        expect(yield* refusal(placedPath(places, outside))).toMatch(
          /outside.png is outside this thread's folders/,
        );
        expect(yield* refusal(placedPath(places, "../../../outside.png"))).toMatch(/outside/);
      }
      expect(yield* refusal(placedPath(remote, join(mock, ".env")))).toMatch(/credentials/);
      expect(yield* refusal(placedPath(local, join(mock, ".env")))).toMatch(/credentials/);
      // Nothing was brought for any of them.
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("reads the shared folder here, from the thread's own machine's path to it too", () =>
    Effect.gen(function* () {
      const { here, mirror, remote, local, synced } = yield* setup;
      const shot = join(here, "notes", "flow.png");
      expect(yield* placedPath(local, shot)).toBe(shot);
      expect(synced).toEqual([]);
      // The worker names its own mirror: brought in step first, then read here.
      expect(yield* placedPath(remote, join(mirror, "notes", "flow.png"))).toBe(shot);
      expect(synced).toEqual(["round"]);
      expect(yield* refusal(placedPath(remote, join(mirror, "..", "..", "outside.png")))).toMatch(
        /outside/,
      );
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("places a question's refs and keeps a link as given", () =>
    Effect.gen(function* () {
      const { remote } = yield* setup;
      const placed = yield* confineQuestionVisuals(
        {
          refs: [
            "docs/design/mocks/event-source-secret/v1.html#a-inbox",
            "https://example.com/spec",
          ],
        },
        (path, want) => placedPath(remote, path, want),
      );
      expect(placed.refs?.[0]).toMatch(/\/event-source-secret\/v1\.html#a-inbox$/);
      expect(placed.refs?.[1]).toBe("https://example.com/spec");
      const refused = yield* refusal(
        confineQuestionVisuals({ refs: ["notes.md", "/etc/hostname"] }, (path, want) =>
          placedPath(remote, path, want),
        ),
      );
      expect(refused).toMatch(/hostname is outside this thread's folders/);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect(
    "refuses a link in the folders to a credential file or a secret place, by what it is",
    () =>
      Effect.gen(function* () {
        const { here, mock, local } = yield* setup;
        // A plain name in the worktree and in the shared folder, each a link to a credential file.
        symlinkSync(join(mock, ".env"), join(mock, "notes.txt"));
        writeFileSync(join(here, "notes", ".env"), "TOKEN=synthetic");
        symlinkSync(join(here, "notes", ".env"), join(here, "notes", "readme.txt"));
        expect(yield* refusal(placedPath(local, join(mock, "notes.txt")))).toMatch(/credentials/);
        expect(yield* refusal(placedPath(local, join(here, "notes", "readme.txt")))).toMatch(
          /credentials/,
        );
        // A deployment's secret place, linked in under a plain name.
        const vault = join(mock, "vault");
        mkdirSync(vault);
        writeFileSync(join(vault, "token"), "synthetic");
        symlinkSync(join(vault, "token"), join(mock, "token.txt"));
        expect(yield* placedPath(local, join(mock, "token.txt"))).toBe(join(mock, "token.txt"));
        expect(
          yield* refusal(placedPath({ ...local, secrets: [vault] }, join(mock, "token.txt"))),
        ).toMatch(/credentials/);
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("writes nothing through a link where copies go, nor past the folder's link", () =>
    Effect.gen(function* () {
      const { dir, here, mock, remote } = yield* setup;
      const elsewhere = join(dir, "elsewhere");
      mkdirSync(elsewhere);
      // attachments/ itself a link out of the shared folder.
      symlinkSync(elsewhere, join(here, BROUGHT_FOLDER));
      expect(yield* refusal(placedPath(remote, join(mock, "v1.html")))).toMatch(
        /isn't a plain folder, so nothing was written/,
      );
      expect(readdirSync(elsewhere)).toEqual([]);
      // The copy's own folder a link, below a real attachments/.
      rmSync(join(here, BROUGHT_FOLDER));
      const first = yield* placedPath(remote, join(mock, "v1.html"));
      const machineFolder = join(first, "..", "..");
      rmSync(machineFolder, { recursive: true });
      symlinkSync(elsewhere, machineFolder);
      expect(yield* refusal(placedPath(remote, join(mock, "v1.html")))).toMatch(
        /nothing was written/,
      );
      expect(readdirSync(elsewhere)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("refuses a host that sends more than it says, or more than a copy may be", () =>
    Effect.gen(function* () {
      const { here, mock, remote } = yield* setup;
      const machine = remote.machine as PlacedMachine;
      const lying = (size: number, data: string): PlacedMachine => ({
        ...machine,
        reads: {
          ...machine.reads,
          part: (path) => Effect.succeed({ path, size, mtime: 1, data }),
        },
      });
      const big = Buffer.alloc(64).toString("base64");
      const place = { root: here, folder: BROUGHT_FOLDER };
      // Says 4 bytes, sends 64.
      expect(
        yield* refusal(
          copyFromMachine(lying(4, big), join(mock, "notes.md"), [mock], "file", place),
        ),
      ).toMatch(/changed while it was read/);
      // Says more than a copy may be.
      expect(
        yield* refusal(
          copyFromMachine(lying(26 * 2 ** 20, big), join(mock, "notes.md"), [mock], "file", place),
        ),
      ).toMatch(/is over the 25 MB/);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("holds copies to the folder's quota, counting what is there already", () =>
    Effect.gen(function* () {
      const { here, mock, remote } = yield* setup;
      const machine = remote.machine as PlacedMachine;
      const place = { root: here, folder: BROUGHT_FOLDER, quota: { maxBytes: 64, maxFiles: 10 } };
      // notes/flow.png (3 bytes) is in the shared folder already; v1.html's folder is far more.
      expect(
        yield* refusal(copyFromMachine(machine, join(mock, "v1.html"), [mock], "file", place)),
      ).toMatch(/no room/);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
      const roomy = { ...place, quota: { maxBytes: 2 ** 20, maxFiles: 10 } };
      yield* copyFromMachine(machine, join(mock, "v1.html"), [mock], "file", roomy);
      // The copy being replaced isn't counted against itself.
      yield* copyFromMachine(machine, join(mock, "v1.html"), [mock], "file", {
        ...roomy,
        quota: { maxBytes: 2 ** 20, maxFiles: 6 },
      });
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("keeps no copy a refused question brought, nor a name Git would take for its own", () =>
    Effect.gen(function* () {
      const { dir, here, mock, worktree, remote } = yield* setup;
      const refused = yield* refusal(
        asked(remote, [join(mock, "v1.html"), join(dir, "there", "outside.png")]),
      );
      expect(refused).toMatch(/outside.png is outside/);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
      writeFileSync(join(worktree, "HEAD"), "ref: refs/heads/main");
      expect(yield* refusal(placedPath(remote, "HEAD"))).toMatch(
        /isn't a name Gram keeps a copy under/,
      );
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("brings nothing from a secret place the other machine's own settings name", () =>
    Effect.gen(function* () {
      const { here, mock, remote } = yield* setup;
      const proc = yield* Proc;
      const vault = join(mock, "vault");
      mkdirSync(vault);
      writeFileSync(join(vault, "token.txt"), "synthetic");
      const guarded: ThreadPlaces = {
        ...remote,
        machine: {
          name: "cachyos",
          reads: fileReadsOn(proc, [vault]),
          files: filesOn(proc),
        },
      };
      expect(yield* refusal(placedPath(guarded, join(vault, "token.txt")))).toMatch(/credentials/);
      // Its folder, brought whole, is refused whole: no part of it is kept.
      expect(yield* refusal(placedPath(guarded, join(mock, "v1.html")))).toMatch(/credentials/);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("copies nothing from a host that doesn't refuse its own secret places", () =>
    Effect.gen(function* () {
      const { here, mock, remote } = yield* setup;
      const machine = remote.machine as PlacedMachine;
      const { partsSecretsHeld: _held, ...older } = machine.reads;
      // A host from before `file-parts-secrets`: contained parts, but no secret check of its own.
      const old: ThreadPlaces = { ...remote, machine: { ...machine, reads: older } };
      expect(older.partsContained).toBe(true);
      expect(yield* refusal(placedPath(old, join(mock, "v1.html")))).toMatch(
        /gram-host on cachyos is older than this Gram/,
      );
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("holds a configured secret link to where it leads at the check, not at start", () =>
    Effect.gen(function* () {
      const { mock, local } = yield* setup;
      const before = join(mock, "kit");
      const after = join(mock, "rotated");
      mkdirSync(after);
      writeFileSync(join(after, "token.txt"), "synthetic");
      const link = join(mock, "secret-link");
      symlinkSync(before, link);
      const places = { ...local, secrets: [link] };
      // The configured link now leads somewhere else than when the server read its settings.
      rmSync(link);
      symlinkSync(after, link);
      expect(yield* refusal(placedPath(places, join(after, "token.txt")))).toMatch(/credentials/);
      expect(yield* refusal(placedPath(places, join(link, "token.txt")))).toMatch(/credentials/);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("counts the quota once for two copies at once", () =>
    Effect.gen(function* () {
      const { here, worktree, remote } = yield* setup;
      const machine = remote.machine as PlacedMachine;
      writeFileSync(join(worktree, "a.md"), "x".repeat(40));
      writeFileSync(join(worktree, "b.md"), "y".repeat(40));
      // Room for one of them beside notes/flow.png, not for both.
      const place = { root: here, folder: BROUGHT_FOLDER, quota: { maxBytes: 60, maxFiles: 10 } };
      const results = yield* Effect.all(
        ["a.md", "b.md"].map((file) =>
          Effect.result(copyFromMachine(machine, join(worktree, file), [worktree], "file", place)),
        ),
        { concurrency: "unbounded" },
      );
      expect(results.filter((result) => result._tag === "Success")).toHaveLength(1);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toHaveLength(1);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("publishes a question's copies with one rename, and records it only then", () =>
    Effect.gen(function* () {
      const { here, mock, worktree, remote } = yield* setup;
      const attachments = join(here, BROUGHT_FOLDER);
      // The record fails: what the batch published is removed, and nothing else.
      let recorded = 0;
      const failed = yield* refusal(
        askedThen(remote, [join(mock, "v1.html"), join(worktree, "notes.md")], () =>
          Effect.suspend(() => {
            recorded += 1;
            return Effect.fail({ message: "the questions file is busy" });
          }),
        ),
      );
      expect(failed).toBe("the questions file is busy");
      expect(recorded).toBe(1);
      expect(filesIn(attachments)).toEqual([]);
      // The folder copies go in is swapped while they are staged: nothing is published, and the
      // question is never recorded.
      const elsewhere = join(here, "elsewhere");
      const swapped = yield* refusal(
        inCopyBatch(
          remote,
          (batch) =>
            placedPath(remote, join(mock, "v1.html"), "file", batch).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  renameSync(attachments, elsewhere);
                  mkdirSync(attachments);
                }),
              ),
            ),
          () =>
            Effect.sync(() => {
              recorded += 1;
            }),
        ),
      );
      expect(swapped).toMatch(/changed while they were written/);
      expect(recorded).toBe(1);
      expect(filesIn(attachments)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("keeps no copy of a hidden file or a page in a hidden folder, named outright", () =>
    Effect.gen(function* () {
      const { here, worktree, remote } = yield* setup;
      mkdirSync(join(worktree, ".github"));
      writeFileSync(join(worktree, ".github", "settings.yml"), "synthetic: true");
      mkdirSync(join(worktree, ".storybook"));
      writeFileSync(join(worktree, ".storybook", "v1.html"), "<!doctype html>");
      writeFileSync(join(worktree, ".npmrc-notes"), "synthetic");
      for (const path of [".github/settings.yml", ".storybook/v1.html", ".npmrc-notes"]) {
        expect(yield* refusal(placedPath(remote, path))).toMatch(/hidden or may hold credentials/);
      }
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect(
    "counts one quota for a sync's write and an attachment published while it arrives",
    () =>
      Effect.gen(function* () {
        const { here, worktree, remote } = yield* setup;
        const machine = remote.machine as PlacedMachine;
        writeFileSync(join(worktree, "a.md"), "x".repeat(40));
        const limit = 64;
        const tree = sharedTree(here, limit);
        const synced = Buffer.from("y".repeat(40));
        const part = (offset: number) =>
          tree.write({
            path: "notes/synced.md",
            offset,
            data: synced.subarray(offset, offset + 20).toString("base64"),
            size: synced.length,
            mtimeMs: 1_000,
            sha256: createHash("sha256").update(synced).digest("hex"),
            ifMatch: SHARED_ABSENT,
          });
        // The sync's first part passes its count (notes/flow.png is 3 bytes)...
        expect(yield* part(0)).toEqual({ placed: false });
        // ...an attachment fits beside what has arrived so far...
        yield* copyFromMachine(machine, join(worktree, "a.md"), [worktree], "file", {
          root: here,
          folder: BROUGHT_FOLDER,
          quota: { maxBytes: limit, maxFiles: 10 },
        });
        // ...so the sync's last part, placed, would take the folder past its limit: it is refused.
        const last = yield* part(20).pipe(Effect.flip);
        expect(last.message).toMatch(/The shared folder is full/);
        expect(existsSync(join(here, "notes", "synced.md"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("never changes what an earlier card opens, refused or kept", () =>
    Effect.gen(function* () {
      const { dir, mock, remote } = yield* setup;
      const [shown] = yield* asked(remote, [join(mock, "v1.html")]);
      const before = readFileSync(shown!, "utf8");
      writeFileSync(join(mock, "v1.html"), "<!doctype html><p>changed");
      const refused = yield* refusal(
        asked(remote, [join(mock, "v1.html"), join(dir, "there", "outside.png")]),
      );
      expect(refused).toMatch(/outside.png is outside/);
      expect(readFileSync(shown!, "utf8")).toBe(before);
      // Kept, the new one is a copy of its own: the earlier card still opens what it showed.
      const [again] = yield* asked(remote, [join(mock, "v1.html")]);
      expect(again).not.toBe(shown);
      expect(readFileSync(again!, "utf8")).toBe("<!doctype html><p>changed");
      expect(readFileSync(shown!, "utf8")).toBe(before);
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect(
    "a host's own file read refuses its secret places, and same-named hosts copy apart",
    () =>
      Effect.gen(function* () {
        const { here, mock, worktree, remote } = yield* setup;
        const proc = yield* Proc;
        const vault = join(worktree, "vault");
        mkdirSync(vault);
        writeFileSync(join(vault, "token.txt"), "synthetic");
        const read = yield* fileReadsOn(proc, [vault])
          .file(join(vault, "token.txt"), [worktree], { allowed: false, refusal: "outside" }, 1024)
          .pipe(Effect.flip);
        expect(read.message).toMatch(/credentials/);
        const machine = remote.machine as PlacedMachine;
        const place = { root: here, folder: BROUGHT_FOLDER };
        const one = yield* copyFromMachine(
          { ...machine, id: "host-a" },
          join(mock, "v1.html"),
          [mock],
          "file",
          place,
        );
        const two = yield* copyFromMachine(
          { ...machine, id: "host-b" },
          join(mock, "v1.html"),
          [mock],
          "file",
          place,
        );
        expect(one).not.toBe(two);
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("keeps no copy of a hidden file reached through a link with a plain name", () =>
    Effect.gen(function* () {
      const { here, worktree, remote } = yield* setup;
      const proc = yield* Proc;
      mkdirSync(join(worktree, ".hidden"));
      writeFileSync(join(worktree, ".hidden", "settings.yml"), "synthetic: true");
      symlinkSync(join(worktree, ".hidden", "settings.yml"), join(worktree, "visible.yml"));
      // The name is plain, so only the host's check of the file it opened can tell.
      expect(yield* refusal(placedPath(remote, "visible.yml"))).toMatch(
        /isn't where it may be read from/,
      );
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
      const part = fileReadsOn(proc).part!;
      const outside = { allowed: false, refusal: "outside" };
      const read = (visibleOnly: boolean) =>
        part(join(worktree, "visible.yml"), [worktree], outside, 0, 1024, visibleOnly);
      expect((yield* read(false)).size).toBeGreaterThan(0);
      expect((yield* read(true).pipe(Effect.flip)).message).toMatch(
        /isn't where it may be read from/,
      );
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect(
    "places a question's copies only once it is accepted, unseen by the sync until then",
    () =>
      Effect.gen(function* () {
        const { here, mock, remote } = yield* setup;
        const tree = sharedTree(here);
        const listed = tree.list.pipe(Effect.map((listing) => listing.entries.map((e) => e.path)));
        let pending = "";
        // Placed and checked, but the question isn't accepted: nothing is placed.
        yield* askedThen(
          remote,
          [join(mock, "v1.html")],
          (placed) =>
            Effect.sync(() => {
              pending = placed[0]!;
              return placed;
            }),
          () => false,
        ).pipe(Effect.tap(() => Effect.sync(() => expect(existsSync(pending)).toBe(false))));
        expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
        // While staged, the copy is neither where it will be nor seen by the sync.
        yield* asked(remote, [join(mock, "v1.html")]);
        const published = yield* listed;
        yield* inCopyBatch(
          remote,
          (batch) =>
            placedPath(remote, join(mock, "v1.html"), "file", batch).pipe(
              Effect.tap((path) =>
                Effect.gen(function* () {
                  expect(existsSync(path)).toBe(false);
                  expect(yield* listed).toEqual(published);
                }),
              ),
            ),
          (path) =>
            Effect.sync(() => {
              expect(existsSync(path)).toBe(true);
            }),
        );
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect(
    "reclaims a stage a request left behind, as the server starts or the next one begins",
    () =>
      Effect.gen(function* () {
        const { here, mock, remote } = yield* setup;
        const attachments = join(here, BROUGHT_FOLDER);
        mkdirSync(join(attachments, `${STAGE_PREFIX}left-behind`, "x"), { recursive: true });
        mkdirSync(join(attachments, `${STAGE_PREFIX}old`, "x"), { recursive: true });
        writeFileSync(join(attachments, `${STAGE_PREFIX}old`, "x", "a.md"), "stale");
        const hourAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
        utimesSync(join(attachments, `${STAGE_PREFIX}old`), hourAgo, hourAgo);
        // The next request takes the old one for an orphan; one under way is left alone.
        yield* asked(remote, [join(mock, "v1.html")]);
        expect(existsSync(join(attachments, `${STAGE_PREFIX}old`))).toBe(false);
        expect(existsSync(join(attachments, `${STAGE_PREFIX}left-behind`))).toBe(true);
        // As the server starts, no request is under way: every stage goes.
        yield* reclaimAllStages(join(here, ".."), Date.now() + 60_000);
        expect(readdirSync(attachments).filter((name) => name.startsWith(STAGE_PREFIX))).toEqual(
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );

  it.effect("keeps no copy of a hard link to a file outside the folders, or to a secret", () =>
    Effect.gen(function* () {
      const { dir, here, worktree, remote } = yield* setup;
      const proc = yield* Proc;
      const secret = join(dir, "there", "token.txt");
      writeFileSync(secret, "synthetic");
      linkSync(secret, join(worktree, "notes-copy.txt"));
      // Its name is plain and in the worktree: the host refuses it for having another name.
      expect(yield* refusal(placedPath(remote, "notes-copy.txt"))).toMatch(/another name too/);
      expect(filesIn(join(here, BROUGHT_FOLDER))).toEqual([]);
      // And a host's own reads know a configured secret by the file it is.
      const read = yield* fileReadsOn(proc, [secret])
        .file(
          join(worktree, "notes-copy.txt"),
          [worktree],
          { allowed: false, refusal: "outside" },
          1024,
        )
        .pipe(Effect.flip);
      expect(read.message).toMatch(/credentials/);
      // So does placing one here.
      const local = { ...remote, machine: undefined, secrets: [secret] };
      expect(yield* refusal(placedPath(local, join(worktree, "notes-copy.txt")))).toMatch(
        /credentials/,
      );
    }).pipe(Effect.scoped, Effect.provide(gitPlatformTest())),
  );
});
