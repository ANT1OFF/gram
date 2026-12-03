import { InvalidState } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_ABSENT,
  SHARED_FILE_MAX_BYTES,
  SHARED_FILES_MAX,
  type SharedEntry,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { idleFile, sameFile } from "./evict-guard.ts";
import { withFolderLock } from "./folder-lock.ts";
import {
  type HashedFile,
  type HeldBin,
  type HeldFolder,
  hashOfPlainFile,
  heldFiles,
  lstatIfThere,
  moveUnlessTaken,
  newUploadName,
  syncFolder,
  takingIn,
} from "./held-files.ts";
import {
  parseStandIn,
  parseStandInText,
  type SharedStandIn,
  STAND_IN_MAX_BYTES,
  STAND_IN_MIN_BYTES,
  standInName,
  standInText,
  standingFor,
} from "./stand-in.ts";
import { SHARED_INCOMING, SHARED_TRASH, type SharedTree } from "./tree.ts";

/** What `placeStandIn` answers: whether the stand-in is now the one asked for. */
export interface SharedStandInPlaced {
  readonly placed: boolean;
}

/**
 * How a new stand-in gets its name: `moveUnlessTaken`, which never replaces what is there. A test
 * gives one that fails.
 */
export type SharedStandInLink = (from: string, to: string) => Promise<boolean>;

/** A machine's copy of the shared folder that knows stand-ins: `SharedTree`, and placing one. */
export interface SharedStandInTree extends SharedTree {
  /**
   * Puts `standIn` beside its path, which must hold no file: in place of no stand-in when
   * `ifMatch` is `SHARED_ABSENT`, else in place of one standing for `ifMatch`'s version, which is
   * held in the trash until the new one is in, so a stop between leaves the old one, never none.
   */
  readonly placeStandIn: (
    standIn: SharedStandIn,
    ifMatch: string,
  ) => Effect.Effect<SharedStandInPlaced, InvalidState>;
  /**
   * Turns the file at `standIn.path` back into a stand-in. What always holds, after any step, stop
   * or race: the path has the file or a valid stand-in for `ifMatch`'s version, which the control
   * plane has, and no bytes the machine hasn't sent are dropped. So it refuses unless the file is
   * `ifMatch`'s version and idle (`idleFile`: no other name, not written lately, no process holds
   * it open, which only Linux can tell, so nothing is evicted elsewhere). It hashes the file where
   * it is, places the stand-in beside it, takes the file out by one rename into a held bin, and
   * drops it only if, there, no process holds it open, it hashes to `ifMatch` again, and nothing
   * touched it (`sameFile`, its change time included) between that check and the end of the hash.
   * Only a process that opens the bin's own path after the check can write to it then. Any other outcome puts the
   * file back and takes the stand-in away; a file that can't be put back keeps its stand-in and
   * holds its path until a listing puts it back.
   */
  readonly evict: (
    standIn: SharedStandIn,
    ifMatch: string,
  ) => Effect.Effect<SharedStandInPlaced, InvalidState>;
}

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const invalid = (message: string) => new InvalidState({ message });
const attempt = <A>(what: string, run: () => Promise<A>): Effect.Effect<A, InvalidState> =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      error instanceof InvalidState ? error : invalid(`${what}: ${messageOf(error)}`),
  });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const nameOf = (path: string) => path.split("/").at(-1)!;

const refuseStandInName = (path: string) => {
  if (standingFor(path) !== undefined)
    throw invalid(`${path} is a stand-in's name, which is never carried as a file`);
};
const namesIn = async (folder: HeldFolder) => new Set(await readdir(folder.at));

const realFileSpelledExactly = async (
  folder: HeldFolder,
  names: ReadonlySet<string>,
  path: string,
) => {
  const info = await lstatIfThere(join(folder.at, nameOf(path)));
  if (info === undefined) return undefined;
  return names.has(nameOf(path)) ? info : ("another spelling" as const);
};

const linkedIn = async (
  link: SharedStandInLink,
  folder: HeldFolder,
  fresh: string,
  name: string,
) => {
  if (!(await link(fresh, join(folder.at, name)))) return false;
  await syncFolder(folder.at);
  return true;
};

/**
 * The folder at `tree` as a machine keeps it, where a file it doesn't hold may have a stand-in
 * beside it (`stand-in.ts`). What always holds:
 *
 * - A stand-in is never the file. Its name is never listed, read, written or removed as a file;
 *   a valid one lists its path as a `remote` entry at the version it names, which nothing copies
 *   up; one that isn't valid is listed as held under its own name, which holds its path: a round
 *   leaves the file alone on both sides, so a broken stand-in is never read as a delete.
 * - A real file beats a stand-in: the path is listed as the file, and a stand-in Gram wrote beside
 *   it is dropped, losing nothing. Only a file spelled exactly as the path counts: on a file system
 *   that matches names by case or Unicode form, another spelling is another file, and the stand-in
 *   stays.
 * - A path is never left with neither while it had one. A stand-in is replaced through a held
 *   bin, put back at once when the new one can't be linked in and by the folder's next opening
 *   after a stop; the new one is flushed to disk, and its folder after the link, before the old
 *   one is dropped or a step answers. When putting the old one back fails too, its path is held,
 *   and every listing tries to put it back, until one does. It is dropped only once the body is in its place, or on a
 *   delete of exactly the version it names. Every path that had a stand-in, or that a step took
 *   meanwhile, is listed again under the folder's lock once the walk is done, as the steps hold
 *   that lock.
 * - A stand-in an agent moved or renamed (its text names another path than its name does) is
 *   never a delete of the file it names: its listing puts a stand-in back at that file's path,
 *   when nothing is there, and holds the moved one where it is. So does one renamed to a name
 *   without the suffix: a file whose bytes are a stand-in's text is held, never sent up as the
 *   file it names. Only removing a stand-in deletes, and only once two rounds in a row find it
 *   gone (`planRound`), so a move that races one listing's walk is found by the next.
 * - A body written over a stand-in is checked and placed under two takings of the folder's lock,
 *   so whoever places stand-ins (a round) must not place one for the same path between them: the
 *   round's own lock keeps that. Only a stand-in still naming the version the body replaced is
 *   dropped after it.
 *
 * A stand-in read once is not read again while its size and times hold. A file system that keeps
 * no change time (FAT, exFAT) can let an edit that keeps them read as the old stand-in; every drop
 * or replace still hashes the stand-in it takes, so that misreading can only refuse a step.
 */
export const withStandIns = (tree: SharedTree): SharedStandInTree =>
  standInsLinkedBy(tree, moveUnlessTaken);

/**
 * `withStandIns`, a new stand-in getting its name by `link`, and `taken` told each file an eviction
 * has taken out, before it is checked: how a test makes a step fail or a file change under it.
 */
export const standInsLinkedBy = (
  tree: SharedTree,
  link: SharedStandInLink,
  taken: (held: string) => Promise<void> = async () => {},
): SharedStandInTree => {
  const base = tree.root;
  const taking = takingIn(base);
  const trash = async (make: boolean) => {
    const at = join(base, SHARED_TRASH);
    if (make)
      await mkdir(at, { mode: 0o700 }).catch((error: unknown) => {
        if (codeOf(error) !== "EEXIST") throw error;
      });
    const info = await lstatIfThere(at);
    if (info === undefined) return undefined;
    if (!info.isDirectory()) throw invalid(`${at} isn't a folder`);
    return at;
  };
  const hand = heldFiles({ base, now: Date.now, trash, moved: () => {}, forget: () => {} });
  const textRead = new Map<string, SharedStandIn | "none">();
  const stuck = new Map<
    string,
    { readonly bin: HeldBin; readonly old: HashedFile; readonly name: string }
  >();
  const putBackStuck = async () => {
    for (const [path, { bin, old, name }] of stuck) {
      const folder = await hand.folder(path, false).catch(() => undefined);
      if (folder === undefined) continue;
      try {
        await hand.putBack(folder, name, bin, old);
        stuck.delete(path);
      } catch {
        const binGone = (await lstatIfThere(bin.file).catch(() => "unknown")) === undefined;
        const names = await namesIn(folder).catch(() => new Set<string>());
        if (binGone && names.has(name)) stuck.delete(path);
      } finally {
        await folder.close();
      }
    }
  };
  const parsed = new Map<
    string,
    {
      readonly key: string;
      readonly read: SharedStandIn | "broken";
      readonly stray?: SharedStandIn;
    }
  >();

  const marked = async <A>(path: string, run: () => Promise<A>): Promise<A> => {
    taking.now.add(path);
    for (const walk of taking.walks) walk.add(path);
    try {
      return await run();
    } finally {
      taking.now.delete(path);
    }
  };

  const readStandIn = async (
    folder: HeldFolder,
    names: ReadonlySet<string>,
    path: string,
  ): Promise<SharedStandIn | "broken" | undefined> => {
    const name = standInName(nameOf(path));
    if (!names.has(name)) return undefined;
    const info = await lstatIfThere(join(folder.at, name));
    if (info === undefined) return undefined;
    if (!info.isFile() || info.size > STAND_IN_MAX_BYTES) return "broken";
    const key = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    const known = parsed.get(path);
    if (known?.key === key) return known.read;
    const handle = await open(
      join(folder.at, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const text = (await handle.readFile()).toString("utf8");
      const read = parseStandIn(standInName(path), text) ?? "broken";
      const stray = read === "broken" ? parseStandInText(text) : undefined;
      parsed.set(path, { key, read, ...(stray === undefined ? {} : { stray }) });
      return read;
    } finally {
      await handle.close();
    }
  };

  const dropStandIn = async (folder: HeldFolder, path: string, was: SharedStandIn) => {
    const bin = await hand.bin(standInName(path));
    const refused = await hand.take(
      folder,
      standInName(nameOf(path)),
      standInName(path),
      sha(standInText(was)),
      bin,
    );
    taking.now.delete(standInName(path));
    if (refused !== undefined) return false;
    await bin.drop();
    parsed.delete(path);
    return true;
  };

  const inFolder = async <A>(
    path: string,
    make: boolean,
    run: (folder: HeldFolder | undefined, names: ReadonlySet<string>) => Promise<A>,
  ): Promise<A> => {
    await tree.ready();
    return withFolderLock(base, () =>
      marked(path, async () => {
        const folder = await hand.folder(path, make);
        try {
          return await run(folder, folder === undefined ? new Set() : await namesIn(folder));
        } finally {
          await folder?.close();
        }
      }),
    );
  };

  const listedAgainInOneFolder = async (
    paths: ReadonlyArray<string>,
    found: Map<string, SharedEntry>,
    held: string[],
    strays: Map<string, SharedStandIn>,
  ) => {
    const folder = await hand.folder(paths[0]!, false);
    if (folder === undefined) {
      for (const path of paths) found.delete(path);
      return;
    }
    try {
      const names = await namesIn(folder);
      for (const path of paths) {
        found.delete(path);
        const standIn = await readStandIn(folder, names, path).catch(() => "broken" as const);
        if (standIn === "broken") {
          held.push(standInName(path));
          const stray = parsed.get(path)?.stray;
          if (stray !== undefined && stray.path !== path && !strays.has(stray.path))
            strays.set(stray.path, stray);
        }
        const real = await realFileSpelledExactly(folder, names, path);
        if (real !== undefined && real !== "another spelling") {
          if (!real.isFile() || real.size > SHARED_FILE_MAX_BYTES) {
            held.push(path);
            continue;
          }
          const part = await Effect.runPromise(tree.read(path, 0, 0)).catch(() => undefined);
          if (part === undefined) {
            held.push(path);
            continue;
          }
          if (typeof standIn === "object")
            await dropStandIn(folder, path, standIn).catch(() => false);
          found.set(path, { path, size: part.size, mtimeMs: real.mtimeMs, sha256: part.sha256 });
        } else if (typeof standIn === "object") {
          const { size, mtimeMs, sha256 } = standIn;
          found.set(path, { path, size, mtimeMs, sha256, remote: true });
        }
      }
    } finally {
      await folder.close();
    }
  };

  const list = Effect.gen(function* () {
    const walked = new Set(taking.now);
    taking.walks.add(walked);
    const listing = yield* tree.list.pipe(
      Effect.ensuring(Effect.sync(() => taking.walks.delete(walked))),
    );
    const entries: SharedEntry[] = [];
    const again = new Set<string>();
    for (const entry of listing.entries) {
      const path = standingFor(entry.path);
      if (path === undefined) entries.push(entry);
      else if (isSharedPath(path) && !isSharedHeldName(path)) again.add(path);
    }
    for (const path of walked) {
      const of = standingFor(path) ?? path;
      if (isSharedPath(of) && !isSharedHeldName(of)) again.add(of);
    }
    for (const path of parsed.keys()) if (!again.has(path)) parsed.delete(path);
    const renamed = new Map<string, SharedStandIn>();
    const hashes = new Set(entries.map((entry) => entry.sha256));
    for (const sha256 of textRead.keys()) if (!hashes.has(sha256)) textRead.delete(sha256);
    for (const entry of entries) {
      if (entry.size > STAND_IN_MAX_BYTES || entry.size < STAND_IN_MIN_BYTES) continue;
      let read = textRead.get(entry.sha256);
      if (read === undefined) {
        const part = yield* tree
          .read(entry.path, 0, entry.size)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (part?.sha256 !== entry.sha256) continue;
        read = parseStandInText(Buffer.from(part.data, "base64").toString("utf8")) ?? "none";
        textRead.set(entry.sha256, read);
      }
      if (read !== "none") renamed.set(entry.path, read);
    }
    if (stuck.size > 0) {
      const before = [...stuck.keys()];
      yield* Effect.promise(() => withFolderLock(base, putBackStuck));
      for (const path of before) if (!stuck.has(path)) again.add(path);
    }
    const quiet = again.size + renamed.size + stuck.size === 0;
    if (quiet) return { ...listing, entries };
    const held = [...listing.held];
    for (const path of stuck.keys()) {
      again.delete(path);
      held.push(path);
    }
    const found = new Map(entries.map((entry) => [entry.path, entry]));
    for (const path of stuck.keys()) found.delete(path);
    for (const path of renamed.keys()) {
      found.delete(path);
      held.push(path);
    }
    const byFolder = new Map<string, string[]>();
    for (const path of [...again].toSorted()) {
      if (held.includes(path)) continue;
      const parent = path.split("/").slice(0, -1).join("/");
      byFolder.set(parent, [...(byFolder.get(parent) ?? []), path]);
    }
    yield* attempt("Couldn't list the shared folder's stand-ins", () =>
      withFolderLock(base, async () => {
        const strays = new Map<string, SharedStandIn>();
        for (const [path, standIn] of renamed)
          if (standIn.path !== path && !strays.has(standIn.path)) strays.set(standIn.path, standIn);
        for (const paths of byFolder.values())
          await listedAgainInOneFolder(paths, found, held, strays).catch(() => {
            for (const path of paths) {
              found.delete(path);
              held.push(path);
            }
          });
        for (const stray of strays.values())
          if (!found.has(stray.path) && !held.includes(stray.path))
            await putBackStray(stray, found).catch(() => {
              held.push(stray.path);
            });
      }),
    );
    const unique = [...new Set(held)];
    return {
      ...listing,
      entries: [...found.values()],
      held: unique.slice(0, SHARED_FILES_MAX),
      complete: listing.complete && unique.length <= SHARED_FILES_MAX,
    };
  });

  const write: SharedTree["write"] = (request, careful) =>
    Effect.gen(function* () {
      yield* attempt(`Couldn't write ${request.path}`, async () => refuseStandInName(request.path));
      if (request.ifMatch === SHARED_ABSENT) return yield* tree.write(request, careful);
      const over = yield* attempt(`Couldn't write ${request.path}`, () =>
        inFolder(request.path, false, async (folder, names) => {
          if (folder === undefined) return false;
          if ((await realFileSpelledExactly(folder, names, request.path)) !== undefined)
            return false;
          const standIn = await readStandIn(folder, names, request.path);
          return typeof standIn === "object" && standIn.sha256 === request.ifMatch;
        }),
      );
      if (!over) return yield* tree.write(request, careful);
      const placed = yield* tree.write({ ...request, ifMatch: SHARED_ABSENT }, careful);
      if (placed.placed)
        yield* attempt(`Couldn't write ${request.path}`, () =>
          inFolder(request.path, false, async (folder, names) => {
            if (folder === undefined) return;
            const standIn = await readStandIn(folder, names, request.path).catch(() => undefined);
            if (typeof standIn === "object" && standIn.sha256 === request.ifMatch)
              await dropStandIn(folder, request.path, standIn);
          }),
        );
      return placed;
    });

  const remove: SharedTree["remove"] = (path, ifMatch) =>
    Effect.gen(function* () {
      yield* attempt(`Couldn't delete ${path}`, async () => refuseStandInName(path));
      const dropped = yield* attempt(`Couldn't delete ${path}`, () =>
        inFolder(path, false, async (folder, names) => {
          if (folder === undefined) return undefined;
          const real = await realFileSpelledExactly(folder, names, path);
          if (real === "another spelling") return false;
          if (real !== undefined) return undefined;
          const standIn = await readStandIn(folder, names, path);
          if (standIn === undefined) return undefined;
          if (standIn === "broken" || standIn.sha256 !== ifMatch) return false;
          return dropStandIn(folder, path, standIn);
        }),
      );
      if (dropped !== undefined) return { removed: dropped };
      return yield* tree.remove(path, ifMatch);
    });

  const freshStandIn = async (standIn: SharedStandIn) => {
    const incoming = join(base, SHARED_INCOMING);
    await mkdir(incoming, { recursive: true, mode: 0o700 });
    const fresh = newUploadName(incoming, standInName(standIn.path), standIn.sha256);
    const handle = await open(
      fresh,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      await handle.writeFile(standInText(standIn));
      await handle.sync();
    } finally {
      await handle.close();
    }
    return fresh;
  };

  const putBackStray = async (standIn: SharedStandIn, found: Map<string, SharedEntry>) => {
    const folder = await hand.folder(standIn.path, true);
    if (folder === undefined) return;
    try {
      const names = await namesIn(folder);
      if ((await lstatIfThere(join(folder.at, nameOf(standIn.path)))) !== undefined) return;
      if ((await lstatIfThere(join(folder.at, standInName(nameOf(standIn.path))))) !== undefined)
        return;
      if (names.has(standInName(nameOf(standIn.path)))) return;
      const fresh = await freshStandIn(standIn);
      try {
        if (!(await linkedIn(link, folder, fresh, standInName(nameOf(standIn.path))))) return;
      } finally {
        await rm(fresh, { force: true });
      }
      const { path, size, mtimeMs, sha256 } = standIn;
      found.set(path, { path, size, mtimeMs, sha256, remote: true });
    } finally {
      await folder.close();
    }
  };

  const placeStandIn: SharedStandInTree["placeStandIn"] = (standIn, ifMatch) =>
    attempt(`Couldn't place a stand-in for ${standIn.path}`, async () => {
      const text = standInText(standIn);
      if (parseStandIn(standInName(standIn.path), text) === undefined)
        throw invalid(`Not a stand-in Gram writes: ${standIn.path}`);
      return inFolder(standIn.path, true, async (folder, names) => {
        if (folder === undefined) return { placed: false };
        if ((await realFileSpelledExactly(folder, names, standIn.path)) !== undefined)
          return { placed: false };
        const was = await readStandIn(folder, names, standIn.path);
        if (ifMatch === SHARED_ABSENT ? was !== undefined : typeof was !== "object")
          return { placed: false };
        if (typeof was === "object" && was.sha256 !== ifMatch) return { placed: false };
        const fresh = await freshStandIn(standIn);
        try {
          const name = standInName(nameOf(standIn.path));
          if (typeof was !== "object") {
            return { placed: await linkedIn(link, folder, fresh, name) };
          }
          const old = { sha256: sha(standInText(was)), size: Buffer.byteLength(standInText(was)) };
          const bin = await hand.bin(standInName(standIn.path));
          const refused = await hand.take(folder, name, standInName(standIn.path), old.sha256, bin);
          taking.now.delete(standInName(standIn.path));
          if (refused !== undefined) return { placed: false };
          const linked = await linkedIn(link, folder, fresh, name).catch(async (error: unknown) => {
            await hand.putBack(folder, name, bin, old).catch(() => {
              stuck.set(standIn.path, { bin, old, name });
            });
            throw error;
          });
          if (linked) {
            await bin.drop();
            parsed.delete(standIn.path);
            return { placed: true };
          }
          await hand.putBack(folder, name, bin, old);
          return { placed: false };
        } finally {
          await rm(fresh, { force: true });
        }
      });
    });

  const evict: SharedStandInTree["evict"] = (standIn, ifMatch) =>
    attempt(`Couldn't put back a stand-in for ${standIn.path}`, async () => {
      if (parseStandIn(standInName(standIn.path), standInText(standIn)) === undefined)
        throw invalid(`Not a stand-in Gram writes: ${standIn.path}`);
      const path = standIn.path;
      return inFolder(path, false, async (folder, names) => {
        const refused = { placed: false };
        if (folder === undefined) return refused;
        const before = await realFileSpelledExactly(folder, names, path);
        if (before === undefined || before === "another spelling") return refused;
        if (!(await idleFile(before, Date.now()))) return refused;
        if ((await readStandIn(folder, names, path)) !== undefined) return refused;
        const body = join(folder.at, nameOf(path));
        const hashed = await hashOfPlainFile(body);
        const after = await lstatIfThere(body);
        if (hashed?.sha256 !== ifMatch || after === undefined || !sameFile(before, after))
          return refused;
        const fresh = await freshStandIn(standIn);
        try {
          if (!(await linkedIn(link, folder, fresh, standInName(nameOf(path))))) return refused;
        } finally {
          await rm(fresh, { force: true });
        }
        const bin = await hand.bin(path);
        const moved = await marked(path, async () => {
          await rename(body, bin.file);
          const info = await lstat(bin.file);
          await taken(bin.file);
          return info;
        }).catch(async (error: unknown) => {
          await bin.drop().catch(() => undefined);
          if ((await lstatIfThere(body)) !== undefined)
            await dropStandIn(folder, path, standIn).catch(() => false);
          throw error;
        });
        const unchanged = await (async () =>
          (await idleFile(moved, Date.now())) &&
          (await hashOfPlainFile(bin.file))?.sha256 === ifMatch &&
          sameFile(moved, await lstat(bin.file)))().catch(() => false);
        if (unchanged) {
          await bin.drop();
          await syncFolder(folder.at);
          return { placed: true };
        }
        const back = await link(bin.file, body).catch(() => undefined);
        if (back === undefined) {
          stuck.set(path, { bin, old: hashed, name: nameOf(path) });
          return refused;
        }
        if (back) await bin.drop();
        else await bin.settle();
        await dropStandIn(folder, path, standIn).catch(() => false);
        return refused;
      });
    });

  const read: SharedTree["read"] = (path, offset, length) =>
    attempt(`Couldn't read ${path}`, async () => refuseStandInName(path)).pipe(
      Effect.andThen(tree.read(path, offset, length)),
    );

  return { ...tree, list, read, write, remove, placeStandIn, evict };
};
