import {
  chmodSync,
  type FSWatcher,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  watch,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FILE_KIND } from "./kept-beside.ts";
import type { KeptRow } from "./kept-rows.ts";

const isMissing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const PRIVATE = "remote-access";
const LOOK_AGAIN_MS = 5_000;

const isKeptFile = (name: string): boolean =>
  name === "cut-at-boot.json" ||
  name === "continuations.json" ||
  name === "companion-threads.json" ||
  name === "kept-card-answers.json" ||
  name === "object-store-deletes.json" ||
  (/^remote-access\/[A-Za-z0-9_-]+\.json$/.test(name) && name !== `${PRIVATE}/serve.json`);

const namesIn = (directory: string): ReadonlyArray<string> =>
  ["", `${PRIVATE}/`]
    .flatMap((folder) => {
      try {
        return readdirSync(join(directory, folder)).map((name) => `${folder}${name}`);
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    })
    .filter(isKeptFile);

/** Puts the kept files in place of those an earlier process left in `directory`. */
export const fillFolder = (directory: string, rows: ReadonlyArray<KeptRow>): void => {
  mkdirSync(join(directory, PRIVATE), { recursive: true, mode: 0o700 });
  chmodSync(join(directory, PRIVATE), 0o700);
  for (const name of namesIn(directory)) rmSync(join(directory, name));
  for (const { table, key, row } of rows) {
    if (table !== FILE_KIND) continue;
    const [name] = key;
    const { text, modifiedMs } = row ?? {};
    if (typeof name !== "string" || !isKeptFile(name) || typeof text !== "string") continue;
    writeFileSync(join(directory, name), text, { mode: 0o600 });
    if (typeof modifiedMs === "number")
      utimesSync(join(directory, name), new Date(), new Date(modifiedMs));
  }
};

/**
 * Calls `changed` with each small file of `directory` that is new, written or gone, as its writer
 * puts it in place. Each is replaced whole, so what is read is always one that was written.
 */
export const watchFolder = (
  directory: string,
  changed: (rows: ReadonlyArray<KeptRow>) => void,
): { readonly look: () => void; readonly close: () => void } => {
  const seen = new Map<string, string>();
  const stamp = (name: string) => {
    const { ino, mtimeMs, size } = lstatSync(join(directory, name));
    return `${ino} ${mtimeMs} ${size}`;
  };
  for (const name of namesIn(directory)) seen.set(name, stamp(name));
  const look = () => {
    const rows: Array<KeptRow> = [];
    const there = new Set<string>();
    for (const name of namesIn(directory)) {
      try {
        const now = stamp(name);
        there.add(name);
        if (seen.get(name) === now) continue;
        const text = readFileSync(join(directory, name), "utf8");
        const modifiedMs = Math.ceil(lstatSync(join(directory, name)).mtimeMs);
        rows.push({ table: FILE_KIND, key: [name], place: 0, row: { text, modifiedMs } });
        seen.set(name, now);
      } catch (error) {
        if (!isMissing(error)) throw error;
        there.delete(name);
      }
    }
    for (const name of seen.keys())
      if (!there.has(name)) {
        seen.delete(name);
        rows.push({ table: FILE_KIND, key: [name], place: 0, row: null });
      }
    if (rows.length > 0) changed(rows);
  };
  const watchers: ReadonlyArray<FSWatcher> = ["", PRIVATE].map((folder) =>
    watch(join(directory, folder), { persistent: false }, (_event, name) => {
      if (name === null || isKeptFile(folder === "" ? name : `${folder}/${name}`)) look();
    }),
  );
  const again = setInterval(look, LOOK_AGAIN_MS);
  again.unref();
  return {
    look,
    close: () => {
      clearInterval(again);
      for (const watcher of watchers) watcher.close();
      look();
    },
  };
};
