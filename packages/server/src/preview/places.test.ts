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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gitPlatformTest } from "../git/platform.ts";
import { fileReadsOn } from "../host/file-reads.ts";
import { filesOn } from "../host/files.ts";
import { confineQuestionVisuals } from "./mocks.ts";
import { BROUGHT_FOLDER, placedPath, type ThreadPlaces } from "./places.ts";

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
  };
  const local: ThreadPlaces = {
    roots: [worktree],
    shared: { ...shared, there: undefined },
    machine: undefined,
  };
  return { dir, worktree, mock, mirror, here, remote, local, synced };
});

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
      expect(existsSync(join(here, BROUGHT_FOLDER))).toBe(false);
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
});
