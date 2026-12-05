import type { Stats } from "node:fs";
import { stat } from "node:fs/promises";
import {
  entryIn,
  holdIn,
  holdTrusted,
  namesIn,
  type OwnedFolder,
  removeIn,
  stillIn,
  writeIn,
} from "./owned-tree.ts";

/** A home of Gram's own for a CLI, and the config folder in it, held while Gram prepares them. */
export interface OwnedHome {
  readonly home: OwnedFolder;
  readonly config: OwnedFolder;
  /** Fails unless both are still the folders held, reached from the data folder without a link. */
  readonly verify: () => Promise<void>;
}

const resetting = new Map<string, Promise<unknown>>();

/**
 * Runs `prepare` on Gram's home `homeName` in `dataDir` and its config folder `configName`, held as
 * private folders of Gram's own (a link standing in for either is removed, never followed), one
 * preparation of that home at a time. Refuses when the config folder is the person's own `native`
 * one.
 */
export const withOwnedHome = async <T>(
  dataDir: string,
  homeName: string,
  configName: string,
  native: string,
  prepare: (owned: OwnedHome) => Promise<T>,
): Promise<T> => {
  const key = `${dataDir}\0${homeName}`;
  const before = resetting.get(key) ?? Promise.resolve();
  const run = before
    .catch(() => {})
    .then(async () => {
      const data = await holdTrusted(dataDir);
      const held: Array<OwnedFolder> = [data];
      try {
        const home = await holdIn(data, homeName, true);
        if (home === undefined) throw new Error(`${homeName} could not be made`);
        held.push(home);
        const config = await holdIn(home, configName, true);
        if (config === undefined) throw new Error(`${configName} could not be made`);
        held.push(config);
        const theirs = await stat(native).catch(() => undefined);
        if (theirs !== undefined && theirs.dev === config.id.dev && theirs.ino === config.id.ino)
          throw new Error("Native and owned homes coincide");
        return await prepare({
          home,
          config,
          verify: async () => {
            await stillIn(data, homeName, home);
            await stillIn(home, configName, config);
          },
        });
      } finally {
        for (const folder of held.toReversed()) await folder.close();
      }
    });
  resetting.set(key, run);
  try {
    return await run;
  } finally {
    if (resetting.get(key) === run) resetting.delete(key);
  }
};

/**
 * Writes `content` to `rel` (`/`-separated) in `root`, readable by its owner alone, making the
 * folders on the way private ones of Gram's own. Nothing on the way is followed through a link,
 * and the file is replaced, never written through, so nothing standing in for either can carry
 * the write elsewhere. Fails unless the folders are still those held once it is written.
 */
export const writePrivate = async (
  root: OwnedFolder,
  rel: string,
  content: string,
): Promise<void> => {
  const steps = rel.split("/");
  const name = steps.pop()!;
  const chain: Array<{ parent: OwnedFolder; name: string; folder: OwnedFolder }> = [];
  try {
    let at = root;
    for (const each of steps) {
      const folder = await holdIn(at, each, true);
      if (folder === undefined) throw new Error(`${each} could not be made`);
      chain.push({ parent: at, name: each, folder });
      at = folder;
    }
    await writeIn(at, name, content);
    for (const link of chain) await stillIn(link.parent, link.name, link.folder);
  } finally {
    for (const link of chain.toReversed()) await link.folder.close();
  }
};

/**
 * What `keepOnly` keeps at a path: a real folder and all in it, a regular file, or a login file the
 * CLI may hold as a link (`login`), kept as it stands and never followed.
 */
export type Kept = "folder" | "file" | "login";

const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

const stepPattern = (step: string) =>
  new RegExp(`^${step.split("*").map(literal).join(".*")}$`, "s");

const matcher = (paths: ReadonlyArray<string>) => {
  const patterns = paths.map((path) => path.split("/").map(stepPattern));
  return (rel: string): ReadonlyArray<number> => {
    const steps = rel.split("/");
    return patterns.flatMap((pattern, index) =>
      pattern.length === steps.length && pattern.every((step, at) => step.test(steps[at]!))
        ? [index]
        : [],
    );
  };
};

const keeps = (want: Kept, found: Stats) =>
  want === "folder"
    ? found.isDirectory()
    : want === "file"
      ? found.isFile()
      : found.isFile() || found.isSymbolicLink();

/**
 * Empties `root` of everything but the `kept` paths in it (relative, `/`-separated, where `*` in a
 * step matches any part of a name), each only while it is what `kept` says. A folder on the way to
 * a kept path is kept only while it is a real folder, and only for what is kept in it; it is made
 * private again (0700) on the way, so one an agent made unreadable is still swept. Links are
 * removed, never followed. Any failure but a name gone meanwhile fails the whole reset.
 */
export const keepOnly = async (
  root: OwnedFolder,
  kept: Readonly<Record<string, Kept>>,
): Promise<void> => {
  const entries = Object.entries(kept);
  const keptAt = matcher(entries.map(([path]) => path));
  const wayAt = matcher([
    ...new Set(
      entries.flatMap(([path]) =>
        path
          .split("/")
          .slice(0, -1)
          .map((_, at, steps) => steps.slice(0, at + 1).join("/")),
      ),
    ),
  ]);
  const sweep = async (folder: OwnedFolder, prefix: string): Promise<void> => {
    for (const name of await namesIn(folder)) {
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const found = await entryIn(folder, name);
      if (found === undefined) continue;
      if (keptAt(rel).some((index) => keeps(entries[index]![1], found))) continue;
      if (wayAt(rel).length > 0 && found.isDirectory()) {
        const child = await holdIn(folder, name);
        if (child === undefined) continue;
        try {
          await sweep(child, rel);
        } finally {
          await child.close();
        }
        continue;
      }
      await removeIn(folder, name);
    }
  };
  await sweep(root, "");
};

/** `env` without the names `inherited` says would bring the person's own config back. */
export const envWithout = (
  env: Readonly<Record<string, string>>,
  inherited: (name: string) => boolean,
): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !inherited(name)));
