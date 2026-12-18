import { chmodSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { randomUUID } from "node:crypto";

import type { CopilotHome } from "./runtime.ts";

/** What Gram's `gh` says, to the runtime or an agent's command, each time it is run. */
export const COPILOT_GH_REFUSAL =
  "gh isn't available to GitHub Copilot in Gram: it would use your GitHub CLI sign-in. git still works with your own git credential helpers, unless one calls gh by name.";

/**
 * Gram's `gh`, first on the runtime's `PATH`: it runs nothing and refuses every call, so neither
 * the runtime (`gh auth token`, `gh auth git-credential`, `gh pr view`) nor a command an agent runs
 * by name reaches the person's GitHub CLI login through it.
 */
export const COPILOT_GH_SHIM = `#!/bin/sh
# gram-copilot-gh-shim
printf '%s\\n' "${COPILOT_GH_REFUSAL}" >&2
exit 1
`;

const SHIM_MODE = 0o700;

/** Gram's `gh` in `home`. */
export const copilotShimFile = (home: CopilotHome): string => join(home.ghShim, "gh");

const statOf = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

const ownedBy = (uid: number | undefined) =>
  process.getuid === undefined || uid === process.getuid();

/**
 * Writes Gram's `gh` into `home` if it isn't there as Gram wrote it, and makes it and its folder
 * the person's alone and runnable again if their mode changed. Leaves alone what isn't a plain
 * file or folder; `copilotShimProblem` then says why. Writes through a new temporary file whose
 * name is `tempName`'s (random), never through one that is already there. Throws on a failed write.
 */
export const writeCopilotShim = (home: CopilotHome, tempName: () => string = randomUUID): void => {
  const folder = statOf(home.ghShim);
  if (folder === undefined || !folder.isDirectory()) return;
  if ((folder.mode & 0o777) !== SHIM_MODE) chmodSync(home.ghShim, SHIM_MODE);
  const file = copilotShimFile(home);
  const found = statOf(file);
  if (found !== undefined && !found.isFile()) return;
  if (found !== undefined && found.nlink === 1 && readFileSync(file, "utf8") === COPILOT_GH_SHIM) {
    if ((found.mode & 0o777) !== SHIM_MODE) chmodSync(file, SHIM_MODE);
    return;
  }
  const temp = `${file}.${tempName()}.tmp`;
  writeFileSync(temp, COPILOT_GH_SHIM, { mode: SHIM_MODE, flag: "wx" });
  chmodSync(temp, SHIM_MODE);
  renameSync(temp, file);
};

/**
 * Why Gram's `gh` can't keep the person's GitHub CLI login from a runtime started with `path`, or
 * `undefined` when it can: its folder and file are the person's own, mode `0700`, the file is the
 * one Gram wrote and has no other name (a hard link), and its folder comes first on `path`. Without `path`, the file alone is checked.
 * Windows has no such `gh` yet, so nothing passes there. Never throws.
 */
export const copilotShimProblem = (
  home: CopilotHome,
  path?: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined => {
  if (platform === "win32")
    return "GitHub Copilot isn't available on Windows yet: Gram can't keep your GitHub CLI sign-in from it there.";
  if (home.ghShim.includes(delimiter))
    return `Gram's Copilot home ${home.root} has a "${delimiter}" in its path, so its gh can't be put first on Copilot's PATH. Move Gram's data folder to use Copilot.`;
  const file = copilotShimFile(home);
  const folder = statOf(home.ghShim);
  if (folder === undefined || !folder.isDirectory() || folder.isSymbolicLink())
    return `${home.ghShim} isn't a folder of Gram's own. Remove it to use Copilot.`;
  if (!ownedBy(folder.uid) || (folder.mode & 0o777) !== SHIM_MODE)
    return `${home.ghShim} isn't yours alone to open (mode 0700). Gram's gh there keeps your GitHub CLI sign-in from Copilot; fix or remove the folder to use Copilot.`;
  const found = statOf(file);
  let ours = false;
  try {
    ours =
      found !== undefined &&
      found.isFile() &&
      found.nlink === 1 &&
      readFileSync(file, "utf8") === COPILOT_GH_SHIM;
  } catch {
    ours = false;
  }
  if (!ours)
    return `${file} isn't the gh Gram wrote, which keeps your GitHub CLI sign-in from Copilot. Remove it to use Copilot.`;
  if (!ownedBy(found?.uid) || ((found?.mode ?? 0) & 0o777) !== SHIM_MODE)
    return `${file} isn't yours alone to run (mode 0700), so Copilot would skip it and find your GitHub CLI sign-in. Fix or remove it to use Copilot.`;
  if (path !== undefined && path.split(delimiter)[0] !== home.ghShim)
    return `Gram's gh isn't first on the PATH Copilot's runtime would get, so it would find your GitHub CLI sign-in.`;
  return undefined;
};
