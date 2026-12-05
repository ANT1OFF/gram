import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { realPathOrOwned } from "@gram/git";

const found = (path: string) => lstat(path).catch(() => undefined);

/** Removes `path` when it is anything but a real folder: a link is removed, never followed. */
const unlessFolder = async (path: string): Promise<void> => {
  const at = await found(path);
  if (at !== undefined && !at.isDirectory()) await rm(path, { force: true });
};

/**
 * Makes `config`, inside `home`, a private folder of Gram's own, refusing when it is the person's
 * own `native` one. A link standing in for either folder is removed, so nothing Gram does there
 * reaches the folder it pointed at.
 */
export const ownedConfigFolder = async (
  home: string,
  config: string,
  native: string,
): Promise<void> => {
  await unlessFolder(home);
  await unlessFolder(config);
  if ((await realPathOrOwned(native)) === (await realPathOrOwned(config)))
    throw new Error("Native and owned homes coincide");
  await mkdir(config, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  await chmod(config, 0o700);
};

/**
 * Writes `content` to `file`, readable by its owner alone, in a folder made private if new. The
 * file is replaced, never written through, so a link left in its place can't carry the write
 * elsewhere.
 */
export const writePrivate = async (file: string, content: string): Promise<void> => {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(temp, content, { mode: 0o600, flag: "wx" });
    await chmod(temp, 0o600);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
};

/** What `keepOnly` keeps at a path: a real folder and all in it, or a regular file. */
export type Kept = "folder" | "file";

/**
 * Empties `root` of everything but the `kept` paths in it (relative, `/`-separated), each only
 * while it is what `kept` says. A folder on the way to a kept path is kept only while it is a real
 * folder, and only for what is kept in it. Links are removed, never followed.
 */
export const keepOnly = async (
  root: string,
  kept: Readonly<Record<string, Kept>>,
): Promise<void> => {
  const ways = new Set(
    Object.keys(kept).flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, at, steps) => steps.slice(0, at + 1).join("/")),
    ),
  );
  const sweep = async (dir: string, prefix: string): Promise<void> => {
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      const path = join(dir, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const at = await found(path);
      if (at === undefined) continue;
      const want = kept[rel];
      if (want === "folder" && at.isDirectory()) continue;
      if (want === "file" && at.isFile()) continue;
      if (want === undefined && ways.has(rel) && at.isDirectory()) {
        await sweep(path, rel);
        continue;
      }
      await rm(path, { recursive: true, force: true });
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
