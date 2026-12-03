import { InvalidState } from "@gram/contracts";
import {
  isSharedHeldName,
  isSharedPath,
  SHARED_ABSENT,
  SHARED_FILE_MAX_BYTES,
  type SharedEntry,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withFolderLock } from "./folder-lock.ts";
import {
  type HeldFolder,
  heldFiles,
  lstatIfThere,
  moveUnlessTaken,
  newUploadName,
  takingIn,
} from "./held-files.ts";
import {
  parseStandIn,
  type SharedStandIn,
  STAND_IN_MAX_BYTES,
  standInName,
  standInText,
  standingFor,
} from "./stand-in.ts";
import { SHARED_INCOMING, SHARED_TRASH, type SharedTree } from "./tree.ts";

/** What `placeStandIn` answers: whether the stand-in is now the one asked for. */
export interface SharedStandInPlaced {
  readonly placed: boolean;
}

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
/**
 * The folder at `tree` as a machine keeps it, where a file it doesn't hold may have a stand-in
 * beside it (`stand-in.ts`). What always holds:
 *
 * - A stand-in is never the file. Its name is never listed, read, written or removed as a file;
 *   a valid one lists its path as a `remote` entry at the version it names, which nothing copies
 *   up; one that isn't valid is listed as held under its own name, which holds its path: a round
 *   leaves the file alone on both sides, so a broken stand-in is never read as a delete.
 * - A real file beats a stand-in: the path is listed as the file, and a stand-in Gram wrote beside
 *   it is dropped, losing nothing.
 * - A path is never left with neither while it had one. A stand-in is replaced through a held
 *   bin, which the folder's next opening puts back after a stop; it is dropped only once the body
 *   is in its place, or on a delete of exactly the version it names. Every path that had a
 *   stand-in, or that a step took meanwhile, is listed again under the folder's lock once the
 *   walk is done, as the steps hold that lock.
 */
export const withStandIns = (tree: SharedTree): SharedStandInTree => {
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
    path: string,
  ): Promise<SharedStandIn | "broken" | undefined> => {
    const name = standInName(nameOf(path));
    const info = await hand.plainFileIn(folder, name, standInName(path));
    if (info === undefined) return undefined;
    if (info.size > STAND_IN_MAX_BYTES) return "broken";
    const handle = await open(
      join(folder.at, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const text = (await handle.readFile()).toString("utf8");
      return parseStandIn(standInName(path), text) ?? "broken";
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
    return true;
  };

  const inFolder = <A>(
    path: string,
    make: boolean,
    run: (folder: HeldFolder | undefined) => Promise<A>,
  ): Promise<A> =>
    withFolderLock(base, () =>
      marked(path, async () => {
        const folder = await hand.folder(path, make);
        try {
          return await run(folder);
        } finally {
          await folder?.close();
        }
      }),
    );

  const listedAgain = async (
    path: string,
  ): Promise<SharedEntry | "held" | "broken" | undefined> => {
    const folder = await hand.folder(path, false);
    if (folder === undefined) return undefined;
    try {
      const real = await lstatIfThere(join(folder.at, nameOf(path)));
      const standIn = await readStandIn(folder, path).catch(() => "broken" as const);
      if (real !== undefined) {
        if (!real.isFile() || real.size > SHARED_FILE_MAX_BYTES) return "held";
        const part = await Effect.runPromise(tree.read(path, 0, 0)).catch(() => undefined);
        if (part === undefined) return "held";
        if (standIn !== undefined && standIn !== "broken")
          await dropStandIn(folder, path, standIn).catch(() => false);
        return { path, size: part.size, mtimeMs: real.mtimeMs, sha256: part.sha256 };
      }
      if (standIn === undefined) return undefined;
      if (standIn === "broken") return "broken";
      return {
        path,
        size: standIn.size,
        mtimeMs: standIn.mtimeMs,
        sha256: standIn.sha256,
        remote: true,
      };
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
    if (again.size === 0) return { ...listing, entries };
    const held = [...listing.held];
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    yield* attempt("Couldn't list the shared folder's stand-ins", () =>
      withFolderLock(base, async () => {
        for (const path of [...again].toSorted()) {
          if (held.includes(path)) continue;
          const found = await listedAgain(path).catch(() => "held" as const);
          if (typeof found === "object") byPath.set(path, found);
          else byPath.delete(path);
          if (found === "held") held.push(path);
          if (found === "broken") held.push(standInName(path));
        }
      }),
    );
    return { ...listing, entries: [...byPath.values()], held };
  });

  const write: SharedTree["write"] = (request, careful) =>
    Effect.gen(function* () {
      yield* attempt(`Couldn't write ${request.path}`, async () => refuseStandInName(request.path));
      if (request.ifMatch === SHARED_ABSENT) return yield* tree.write(request, careful);
      const over = yield* attempt(`Couldn't write ${request.path}`, () =>
        inFolder(request.path, false, async (folder) => {
          if (folder === undefined) return false;
          if ((await lstatIfThere(join(folder.at, nameOf(request.path)))) !== undefined)
            return false;
          const standIn = await readStandIn(folder, request.path);
          return typeof standIn === "object" && standIn.sha256 === request.ifMatch;
        }),
      );
      if (!over) return yield* tree.write(request, careful);
      const placed = yield* tree.write({ ...request, ifMatch: SHARED_ABSENT }, careful);
      if (placed.placed)
        yield* attempt(`Couldn't write ${request.path}`, () =>
          inFolder(request.path, false, async (folder) => {
            if (folder === undefined) return;
            const standIn = await readStandIn(folder, request.path).catch(() => undefined);
            if (typeof standIn === "object") await dropStandIn(folder, request.path, standIn);
          }),
        );
      return placed;
    });

  const remove: SharedTree["remove"] = (path, ifMatch) =>
    Effect.gen(function* () {
      yield* attempt(`Couldn't delete ${path}`, async () => refuseStandInName(path));
      const dropped = yield* attempt(`Couldn't delete ${path}`, () =>
        inFolder(path, false, async (folder) => {
          if (folder === undefined) return undefined;
          if ((await lstatIfThere(join(folder.at, nameOf(path)))) !== undefined) return undefined;
          const standIn = await readStandIn(folder, path);
          if (standIn === undefined) return undefined;
          if (standIn === "broken" || standIn.sha256 !== ifMatch) return false;
          return dropStandIn(folder, path, standIn);
        }),
      );
      if (dropped !== undefined) return { removed: dropped };
      return yield* tree.remove(path, ifMatch);
    });

  const placeStandIn: SharedStandInTree["placeStandIn"] = (standIn, ifMatch) =>
    attempt(`Couldn't place a stand-in for ${standIn.path}`, async () => {
      const text = standInText(standIn);
      if (parseStandIn(standInName(standIn.path), text) === undefined)
        throw invalid(`Not a stand-in Gram writes: ${standIn.path}`);
      return inFolder(standIn.path, true, async (folder) => {
        if (folder === undefined) return { placed: false };
        if ((await lstatIfThere(join(folder.at, nameOf(standIn.path)))) !== undefined)
          return { placed: false };
        const was = await readStandIn(folder, standIn.path);
        if (ifMatch === SHARED_ABSENT ? was !== undefined : typeof was !== "object")
          return { placed: false };
        if (typeof was === "object" && was.sha256 !== ifMatch) return { placed: false };
        const incoming = join(base, SHARED_INCOMING);
        await mkdir(incoming, { recursive: true, mode: 0o700 });
        const fresh = newUploadName(incoming, standInName(standIn.path), standIn.sha256);
        await writeFile(fresh, text, { flag: "wx", mode: 0o600 });
        try {
          const name = standInName(nameOf(standIn.path));
          if (typeof was !== "object")
            return { placed: await moveUnlessTaken(fresh, join(folder.at, name)) };
          const bin = await hand.bin(standInName(standIn.path));
          const refused = await hand.take(
            folder,
            name,
            standInName(standIn.path),
            sha(standInText(was)),
            bin,
          );
          taking.now.delete(standInName(standIn.path));
          if (refused !== undefined) return { placed: false };
          if (await moveUnlessTaken(fresh, join(folder.at, name))) {
            await bin.drop();
            return { placed: true };
          }
          await hand.putBack(folder, name, bin, { sha256: sha(standInText(was)), size: 0 });
          return { placed: false };
        } finally {
          await rm(fresh, { force: true });
        }
      });
    });

  const read: SharedTree["read"] = (path, offset, length) =>
    attempt(`Couldn't read ${path}`, async () => refuseStandInName(path)).pipe(
      Effect.andThen(tree.read(path, offset, length)),
    );

  return { ...tree, list, read, write, remove, placeStandIn };
};
