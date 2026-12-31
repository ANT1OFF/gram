import type { UserInput } from "@gram/contracts";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { landing } from "./acp/permissions.ts";

/**
 * The folders a session that runs no commands keeps to (`OpenSessionOptions.commands`): its files
 * are read and written under `roots`, whose first a relative path is read from, and only read under
 * what `reads` allows. The machine's own user is the outer wall; this one is for the agent's tools.
 */
export interface HeldFolders {
  readonly roots: ReadonlyArray<string>;
  /** Whether a path outside `roots`, links followed, may be read all the same. */
  readonly reads?: (real: string) => boolean;
}

/** What a file call outside those folders is refused with. */
export const HELD_PATH_REFUSAL =
  "This thread runs no commands and keeps to its own folder: it can't reach that path.";

const NEVER = /^\/(?:proc|sys|dev)(?:\/|$)/;

const realOf = (path: string): string | undefined => {
  let at = path;
  for (;;) {
    try {
      return join(realpathSync(at), relative(at, path));
    } catch {
      if (dirname(at) === at) return undefined;
      at = dirname(at);
    }
  }
};

const under = (root: string, path: string): boolean => {
  const rest = relative(root, path);
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`));
};

const realRoots = (folders: HeldFolders) =>
  folders.roots.flatMap((root) => {
    try {
      return [realpathSync(root)];
    } catch {
      return [];
    }
  });

const placed = (path: unknown, folders: HeldFolders): string | undefined => {
  const [cwd] = folders.roots;
  if (cwd === undefined || typeof path !== "string" || path === "" || path.includes("\0"))
    return undefined;
  if (path.startsWith("~") || path.startsWith("\\\\") || path.split(/[\\/]/).includes(".."))
    return undefined;
  const at = resolve(cwd, path);
  return NEVER.test(at) ? undefined : at;
};

/** Whether `path` may be read: really inside the folders, every link in it followed. */
export const heldRead = (path: unknown, folders: HeldFolders): boolean => {
  const at = placed(path, folders);
  const real = at === undefined ? undefined : realOf(at);
  if (real === undefined || NEVER.test(real)) return false;
  return realRoots(folders).some((root) => under(root, real)) || folders.reads?.(real) === true;
};

/**
 * Whether `path` may be written: really inside the folders, not through a link, and nothing of a
 * repository's own (`.git`), whose settings name programs that git runs.
 */
export const heldWrite = (path: unknown, folders: HeldFolders): boolean => {
  const at = placed(path, folders);
  const real = at === undefined ? undefined : landing(at);
  if (at === undefined || real === undefined || NEVER.test(real)) return false;
  if ([at, real].some((each) => each.toLowerCase().split(/[\\/]/).includes(".git"))) return false;
  return realRoots(folders).some((root) => under(root, real));
};

/** Whether a glob names only what is under the folder it is looked for in. */
export const heldGlob = (pattern: unknown): boolean =>
  typeof pattern === "string" &&
  !/[\\\0]/.test(pattern) &&
  !/(?:^|[{,(|])\s*[~/]/.test(pattern) &&
  !/(?:^|[/{,(|])\s*\.\.(?:[/},)|]|$)/.test(pattern);

const JOINER = "\u2060";

/**
 * `text` with each `@` mention of a file outside the folders broken by a character nobody sees, so
 * an agent's CLI, which puts a mentioned file into the prompt itself and asks nobody, leaves it as
 * words. Other mentions, handles and addresses stay as they are.
 */
export const withoutOutsideMentions = (text: string, folders: HeldFolders): string => {
  const inside = (said: string): boolean =>
    !/:\/\/|\$/.test(said) &&
    [
      said,
      said.replace(/^["'`(<[{]+/, ""),
      said.replace(/#.*$/s, ""),
      said.replace(/[)\]}>,.;:!?"'`]+$/, ""),
    ].every((name) => name === "" || heldRead(name, folders));
  let given = "";
  let from = 0;
  for (const { index } of text.matchAll(/@(?!\u2060)/g)) {
    const after = text.slice(index + 1);
    const quoted = /^(["'`])([^\n]*?)\1/.exec(after)?.[2];
    const bare = /^[^\s@]*/.exec(after)?.[0] ?? "";
    if ((quoted === undefined || inside(quoted)) && inside(bare)) continue;
    given += `${text.slice(from, index + 1)}${JOINER}`;
    from = index + 1;
  }
  return given + text.slice(from);
};

/** `text` as words when it starts with a slash command that isn't one of `allowed`. */
export const withoutOtherCommands = (text: string, allowed: ReadonlySet<string>): string => {
  const name = /^\s*\/(\S*)/.exec(text)?.[1];
  return name === undefined || allowed.has(name) ? text : JOINER + text;
};

/** The files a person attached, and the rest of the folder Gram keeps this thread's in. */
export const makeHeldAttachments = (threadId: string) => {
  const files = new Set<string>();
  const folders = new Set<string>();
  return {
    note: (input: UserInput): void => {
      for (const { path } of input.attachments ?? []) {
        const real = isAbsolute(path) ? realOf(path) : undefined;
        if (real === undefined) continue;
        files.add(real);
        if (basename(dirname(real)) === threadId) folders.add(dirname(real));
      }
    },
    reads: (real: string): boolean =>
      files.has(real) || [...folders].some((folder) => under(folder, real)),
  };
};
