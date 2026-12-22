import * as Effect from "effect/Effect";
import { redactText } from "../logging/redact.ts";
import {
  confinedTree,
  HISTORY_DIR,
  HISTORY_ENTRY,
  historyKey,
  MEMORY_MAX_DEPTH,
  MEMORY_READ_MAX_BYTES,
  type MemoryError,
  memoryPathProblem,
  VERSION,
  versionRel,
} from "./memory.ts";
import type { CarriedVersion, MemoryToCarry, ReplacedText, StoredFile } from "./memory-stored.ts";
import { refuse } from "./memory-writer.ts";
import { adoptedNote } from "./memory-versions.ts";

/** Replaced texts carried with one version, newest first, before the rest stay on the disk. */
export const CARRIED_HISTORY_MAX_BYTES = 4 * 2 ** 20;

const leftOnDisk = (what: string) => (workspaceId: string, version: string, error: MemoryError) =>
  Effect.logWarning(`${what}; left on the disk`).pipe(
    Effect.annotateLogs({ workspaceId, version, error: error.message }),
  );

const historyPath = (key: string): string => key.replaceAll("%2F", "/").replaceAll("%25", "%");

/**
 * Reads what memory on the disk under `root` holds for a workspace, every kept version with its
 * replaced texts, for a store that has nothing of it yet. Nothing on the disk is changed.
 * `undefined` when there is no memory there. A current note that can't be read fails the whole, so
 * memory is never moved in part. A file too big for memory to have read, an older version or
 * replaced texts that can't be read are left on the disk, and logged.
 */
export const carriedFromDisk = (root: string) => {
  const tree = confinedTree(root);

  const filesUnder = (workspaceId: string, version: string) =>
    Effect.gen(function* () {
      const within = versionRel(version);
      const files: Array<StoredFile> = [];
      const visit = (dir: string, depth: number): Effect.Effect<void, MemoryError> =>
        Effect.gen(function* () {
          const rel = dir === "" ? within : `${within}/${dir}`;
          for (const entry of (yield* tree.listDir(workspaceId, rel, within)) ?? []) {
            const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
            if (entry.kind === "dir") {
              if (!entry.name.startsWith(".") && depth < MEMORY_MAX_DEPTH)
                yield* visit(path, depth + 1);
              continue;
            }
            if (entry.kind !== "file" || memoryPathProblem(path) !== undefined) continue;
            const at = yield* tree.resolveInTree(workspaceId, `${within}/${path}`, within);
            if ((at.stats?.size ?? 0) > MEMORY_READ_MAX_BYTES) {
              yield* Effect.logWarning("memory file too big to move; left on the disk").pipe(
                Effect.annotateLogs({ workspaceId, version, path }),
              );
              continue;
            }
            const text = yield* tree.readText(workspaceId, `${within}/${path}`, within, path);
            files.push({
              path,
              content: redactText(text),
              modifiedAt: Math.round(at.stats?.mtimeMs ?? 0),
            });
          }
        });
      yield* visit("", 1);
      return files;
    });

  const historyUnder = (workspaceId: string, version: string) =>
    Effect.gen(function* () {
      const within = versionRel(version);
      const top = `${within}/${HISTORY_DIR}`;
      const found: Array<{ readonly rel: string; readonly path: string; readonly at: number }> = [];
      for (const folder of (yield* tree.listDir(workspaceId, top, within)) ?? []) {
        const path = historyPath(folder.name);
        if (folder.kind !== "dir" || historyKey(path) !== folder.name) continue;
        if (memoryPathProblem(path) !== undefined) continue;
        for (const entry of (yield* tree.listDir(workspaceId, `${top}/${folder.name}`, within)) ??
          [])
          if (entry.kind === "file" && HISTORY_ENTRY.test(entry.name))
            found.push({
              rel: `${top}/${folder.name}/${entry.name}`,
              path,
              at: Number.parseInt(entry.name, 10),
            });
      }
      const history: Array<ReplacedText> = [];
      let bytes = 0;
      for (const { rel, path, at } of found.toSorted((a, b) => b.at - a.at)) {
        const size = (yield* tree.resolveInTree(workspaceId, rel, within)).stats?.size ?? 0;
        if (size > MEMORY_READ_MAX_BYTES) continue;
        bytes += size;
        if (bytes > CARRIED_HISTORY_MAX_BYTES) break;
        const text = yield* tree.readText(workspaceId, rel, within, path);
        history.push({ path, at, content: redactText(text) });
      }
      return history;
    });

  const versionOf = (workspaceId: string, version: string) =>
    Effect.gen(function* () {
      const within = versionRel(version);
      const rel = `${within}/.adopted`;
      const note =
        (yield* tree.resolveInTree(workspaceId, rel, within)).kind === "file"
          ? adoptedNote(yield* tree.readText(workspaceId, rel, within, ".adopted"))
          : {};
      const stats = (yield* tree.resolveInTree(workspaceId, within, "")).stats;
      const carried: CarriedVersion = {
        version,
        ...note,
        adoptedAt: note.adoptedAt ?? Math.round(stats?.birthtimeMs || stats?.mtimeMs || 0),
        files: yield* filesUnder(workspaceId, version),
        history: yield* historyUnder(workspaceId, version).pipe(
          Effect.catch((error) =>
            Effect.as(leftOnDisk("replaced texts not moved")(workspaceId, version, error), []),
          ),
        ),
      };
      return carried;
    });

  return (workspaceId: string): Effect.Effect<MemoryToCarry | undefined, MemoryError> =>
    Effect.gen(function* () {
      const names = ((yield* tree.listDir(workspaceId, "versions", "")) ?? [])
        .filter((entry) => entry.kind === "dir" && VERSION.test(entry.name))
        .map((entry) => entry.name)
        .toSorted();
      const pointer = yield* tree.resolveInTree(workspaceId, "CURRENT", "");
      const current =
        pointer.kind === "missing"
          ? names.at(-1)
          : (yield* tree.readText(workspaceId, "CURRENT", "", "CURRENT")).trim();
      if (current === undefined) return undefined;
      if (!VERSION.test(current)) return yield* refuse("CURRENT doesn't name a memory version");
      if (!names.includes(current))
        return yield* refuse(`CURRENT names memory version ${current}, which isn't there`);
      const versions: Array<CarriedVersion> = [];
      for (const name of names) {
        const read = yield* Effect.result(versionOf(workspaceId, name));
        if (read._tag === "Success") versions.push(read.success);
        else if (name === current) return yield* read.failure;
        else yield* leftOnDisk("old memory version not moved")(workspaceId, name, read.failure);
      }
      return { current, versions };
    });
};
