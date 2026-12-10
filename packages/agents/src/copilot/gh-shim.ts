import { chmodSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

import type { CopilotHome } from "./runtime.ts";

/**
 * Gram's `gh`, first on the runtime's `PATH`, so the runtime's own lookups of the person's GitHub
 * CLI login (`gh auth token`, `gh auth git-credential`) find none. It refuses:
 * - `auth`, `config`, `alias`, `extension` (and `extensions`, `ext`), `copilot`, `skill` and
 *   `preview` wherever they appear among the arguments, and any `--show-token`;
 * - any command that isn't one of gh's own, which is how an alias or an extension is run.
 *
 * Everything else goes to the next `gh` on `PATH` that isn't one of Gram's (each carries the
 * marker on its second line), so an agent's `gh pr view` still runs as the person.
 */
export const COPILOT_GH_SHIM = `#!/bin/sh
# gram-copilot-gh-shim
set -f
refuse() {
  echo "gh: Gram's GitHub Copilot doesn't run \\"$1\\": it keeps your GitHub CLI sign-in from Copilot." >&2
  exit 1
}
command=""
for arg in "$@"; do
  case "$arg" in
  auth | config | alias | extension | extensions | ext | copilot | skill | preview | --show-token*) refuse "$arg" ;;
  esac
  if [ -z "$command" ]; then
    case "$arg" in -*) ;; *) command=$arg ;; esac
  fi
done
case "$command" in
"" | agent-task | api | attestation | browse | cache | co | codespace | completion | discussion | gist | gpg-key | help | issue | label | licenses | org | pr | project | release | repo | ruleset | run | search | secret | ssh-key | status | variable | version | workflow) ;;
*) refuse "$command" ;;
esac
IFS=:
for dir in $PATH; do
  [ -n "$dir" ] || dir=.
  [ -f "$dir/gh" ] && [ -x "$dir/gh" ] || continue
  head -c 64 "$dir/gh" 2>/dev/null | grep -q gram-copilot-gh-shim && continue
  exec "$dir/gh" "$@"
done
echo "gh: command not found" >&2
exit 127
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
 * file or folder; `copilotShimProblem` then says why. Throws on a failed write.
 */
export const writeCopilotShim = (home: CopilotHome): void => {
  const folder = statOf(home.ghShim);
  if (folder === undefined || !folder.isDirectory()) return;
  if ((folder.mode & 0o777) !== SHIM_MODE) chmodSync(home.ghShim, SHIM_MODE);
  const file = copilotShimFile(home);
  const found = statOf(file);
  if (found !== undefined && !found.isFile()) return;
  if (found !== undefined && readFileSync(file, "utf8") === COPILOT_GH_SHIM) {
    if ((found.mode & 0o777) !== SHIM_MODE) chmodSync(file, SHIM_MODE);
    return;
  }
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, COPILOT_GH_SHIM, { mode: SHIM_MODE });
  chmodSync(temp, SHIM_MODE);
  renameSync(temp, file);
};

/**
 * Why Gram's `gh` can't keep the person's GitHub CLI login from a runtime started with `path`, or
 * `undefined` when it can: its folder and file are the person's own, mode `0700`, the file is the
 * one Gram wrote, and its folder comes first on `path`. Without `path`, the file alone is checked.
 * Windows has no such `gh` yet, so nothing passes there. Never throws.
 */
export const copilotShimProblem = (
  home: CopilotHome,
  path?: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined => {
  if (platform === "win32")
    return "GitHub Copilot isn't available on Windows yet: Gram can't keep your GitHub CLI sign-in from it there.";
  const file = copilotShimFile(home);
  const folder = statOf(home.ghShim);
  if (folder === undefined || !folder.isDirectory() || folder.isSymbolicLink())
    return `${home.ghShim} isn't a folder of Gram's own. Remove it to use Copilot.`;
  if (!ownedBy(folder.uid) || (folder.mode & 0o777) !== SHIM_MODE)
    return `${home.ghShim} isn't yours alone to open (mode 0700). Gram's gh there keeps your GitHub CLI sign-in from Copilot; fix or remove the folder to use Copilot.`;
  const found = statOf(file);
  let ours = false;
  try {
    ours = found !== undefined && found.isFile() && readFileSync(file, "utf8") === COPILOT_GH_SHIM;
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
