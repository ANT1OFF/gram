import type { ApprovalScope, PermissionMode } from "@gram/contracts";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import type { OutwardGate } from "../host.ts";
import { gateAsks, outwardKind } from "../outward.ts";
import { type Json, record, records, text } from "./json.ts";
import { besideNodePatterns } from "./scripts.ts";

/** The ACP option to pick for an answer, from the ones the request offered. */
export interface PermissionOption {
  readonly optionId: string;
  readonly kind: string;
}

/** The options a `session/request_permission` offers. */
export const offeredOptions = (params: Json): ReadonlyArray<PermissionOption> =>
  records(params["options"]).flatMap((option): Array<PermissionOption> => {
    const optionId = text(option["optionId"]);
    const kind = text(option["kind"]);
    return optionId === undefined || kind === undefined ? [] : [{ optionId, kind }];
  });

/** Gram's scope for an option: `allow_always` is session-long when its id says so. */
export const scopeOf = (option: PermissionOption): ApprovalScope | undefined => {
  if (option.kind === "allow_once") return "once";
  if (option.kind === "allow_always")
    return option.optionId.endsWith("-session") ? "session" : "always";
  return undefined;
};

/**
 * `params` offering only the grants the agent's `scopes` hold: an option for a longer grant, which
 * the agent would keep past what Gram lets it, is left out.
 */
export const withinScopes = (params: Json, scopes: ReadonlyArray<ApprovalScope>): Json => ({
  ...params,
  options: records(params["options"]).filter((option) => {
    const [offered] = offeredOptions({ options: [option] });
    const scope = offered === undefined ? undefined : scopeOf(offered);
    return scope === undefined || scopes.includes(scope);
  }),
});

/** The option that carries `decision` at `scope`, falling back to the narrowest allow. */
export const optionFor = (
  options: ReadonlyArray<PermissionOption>,
  decision: "allow" | "deny",
  scope: ApprovalScope | undefined,
): PermissionOption | undefined => {
  if (decision === "deny")
    return (
      options.find((option) => option.kind === "reject_once") ??
      options.find((option) => option.kind.startsWith("reject"))
    );
  return (
    options.find((option) => scope !== undefined && scopeOf(option) === scope) ??
    options.find((option) => option.kind === "allow_once")
  );
};

/** The answer to a permission request that takes `option`, or withdraws where there is none. */
export const outcomeOf = (option: PermissionOption | undefined): Json => ({
  outcome:
    option === undefined
      ? { outcome: "cancelled" }
      : { outcome: "selected", optionId: option.optionId },
});

/** The input keys a coding agent names an edited path by. */
export const EDIT_PATH_KEYS = [
  "file_path",
  "target_file",
  "path",
  "notebook_path",
  "target_directory",
];

const exists = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/**
 * Where `path` really is: its nearest existing ancestor with links followed, and the rest of it
 * under that, so a file not made yet lands where it would be made. `undefined` when it can't be
 * told, when `path` itself is a link (its target could change before it is used), or when it is a
 * file with other hard links, any of which may sit outside the folder.
 */
export const landing = (path: string): string | undefined => {
  let at = path;
  while (exists(at) === undefined) {
    if (dirname(at) === at) return undefined;
    at = dirname(at);
  }
  const found = exists(at);
  if (at === path && found?.isSymbolicLink() === true) return undefined;
  if (at === path && found !== undefined && found.isFile() && found.nlink > 1) return undefined;
  try {
    return join(realpathSync(at), relative(at, path));
  } catch {
    return undefined;
  }
};

/**
 * Whether every path an edit request names (its `locations` and its input's `keys`) lands, once
 * links are followed, inside one of `roots`, the first of which relative paths are read from. A
 * request naming no path, or a path with a `..` step or ending in a link, is not.
 */
export const editWithin = (
  call: Json,
  roots: ReadonlyArray<string>,
  keys: ReadonlyArray<string> = EDIT_PATH_KEYS,
): boolean => {
  const [cwd] = roots;
  if (cwd === undefined) return false;
  const input = record(call["rawInput"]);
  const named = [
    ...records(call["locations"]).map((at) => at["path"]),
    ...keys.map((key) => input[key]),
  ].filter((path) => path !== undefined);
  if (named.length === 0) return false;
  const inside = roots.flatMap((root) => {
    try {
      return [realpathSync(resolve(root))];
    } catch {
      return [];
    }
  });
  return named.every((path) => {
    if (typeof path !== "string" || path === "" || path.split(/[\\/]/).includes("..")) return false;
    const real = landing(resolve(cwd, path));
    return (
      real !== undefined &&
      inside.some((root) => {
        const rest = relative(root, real);
        return rest === "" || (!rest.split(/[\\/]/).includes("..") && !isAbsolute(rest));
      })
    );
  });
};

const READING_KINDS: ReadonlySet<string> = new Set(["read", "search", "fetch", "think"]);

const WRITING_KINDS: ReadonlySet<string> = new Set(["edit", "delete", "move"]);

const inGuarded = (path: string, guarded: ReadonlySet<string>) =>
  path.split(/[\\/]/).some((step) => guarded.has(step.toLowerCase()));

const GLOB = /[*?[{]/;

const MAX_GLOB_LENGTH = 4096;
const MAX_GLOB_DEPTH = 32;
const MAX_GLOB_CHOICES = 65_536;

const matchesGuarded = (step: string, guarded: ReadonlySet<string>): boolean => {
  const groups: {
    before: number;
    alternatives: number;
    starsBefore: number;
    mostStars: number;
  }[] = [];
  let choices = 1;
  let stars = 0;
  let longest = 0;
  for (const name of guarded) longest = Math.max(longest, name.length);
  let source = "";

  for (let at = 0; at < step.length; at += 1) {
    const char = step[at]!;
    if (at >= MAX_GLOB_LENGTH) return true;
    if (char === "*") {
      if (step[at - 1] === "*") continue;
      stars += 1;
      source += ".*";
    } else if (char === "?") source += ".";
    else if (char === "[") {
      const end = step.indexOf("]", at + 2);
      if (end < 0) return false;
      if (end >= MAX_GLOB_LENGTH) return true;
      const set = step
        .slice(at + 1, end)
        .replace(/^!/, "^")
        .replace(/[\\\]]/g, "\\$&");
      try {
        source += new RegExp(`[${set}]`).source;
      } catch {
        source += ".";
      }
      at = end;
    } else if (char === "{") {
      if (groups.length >= MAX_GLOB_DEPTH) return true;
      groups.push({ before: choices, alternatives: 0, starsBefore: stars, mostStars: 0 });
      choices = 1;
      source += "(?:";
    } else if (char === "}" && groups.length > 0) {
      const group = groups.pop()!;
      stars = Math.max(stars, group.mostStars);
      choices = group.before * (group.alternatives + choices);
      source += ")";
    } else if (char === "," && groups.length > 0) {
      const group = groups[groups.length - 1]!;
      group.alternatives += choices;
      group.mostStars = Math.max(group.mostStars, stars);
      stars = group.starsBefore;
      choices = 1;
      source += "|";
    } else source += char.replace(/[.+^$()|\\]/g, "\\$&");
    if (choices > MAX_GLOB_CHOICES) return true;
  }
  if (groups.length > 0) return false;
  for (let count = 1; count <= stars; count += 1) {
    choices = (choices * (longest + count)) / count;
    if (choices > MAX_GLOB_CHOICES) return true;
  }
  try {
    const pattern = new RegExp(`^${source}$`, "is");
    return [...guarded].some(
      (name) => (!name.startsWith(".") || step.startsWith(".")) && pattern.test(name),
    );
  } catch {
    return true;
  }
};

const MIN_SPELLED_BY_SUBSTITUTION = 4;

const MIN_SPELLED_OF_HIDDEN = 3;

/** Whether a step of a path in `line` is a shell glob that matches one of the `guarded` names. */
export const globsGuarded = (line: string, guarded: ReadonlySet<string>, minSpelled = 0) =>
  line
    .split(/[\s;&|()<>'"`=]+/)
    .flatMap((word) => word.split(/[\\/]/))
    .filter((step) => GLOB.test(step) && !/^[*?]+$/.test(step))
    .filter((step) => step.replace(/\[[^[\]]*\]|[*?{},]/g, "").length >= minSpelled)
    .some((step) => matchesGuarded(step, guarded));

const QUOTED =
  /\\(?:[^\n]#*|\n)|(?<![^\s;&|()])#[^\n]*|\$'(?:[^'\\]|\\[\s\S])*('?)|'[^']*('?)|\$?"(?:[^"\\]|\\[\s\S])*("?)/g;

const CHARACTER_CODE =
  /\\x([0-9a-fA-F]{1,2})|\\u([0-9a-fA-F]{1,4})|\\U([0-9a-fA-F]{1,8})|\\([0-7]{1,3})/g;

const characterOf = (code: number) => (code > 0x10ffff ? "" : String.fromCodePoint(code));

/**
 * `command` as a shell would join it, so a name split up reads whole: without quotes, backslashes
 * and line continuations, and with the character codes of `$'…'` read. A wildcard inside quotes is
 * none to the shell, so it stays no wildcard once the quotes are gone. An apostrophe
 * in a comment or after a backslash opens no quote, and one that never closes hides nothing.
 */
export const asShellJoins = (command: string): string =>
  command
    .replace(QUOTED, (quoted, coded?: string, single?: string, double?: string) =>
      coded || single || double ? quoted.replace(/^\$/, "").replace(/[*?[\]]/g, "\u0001") : quoted,
    )
    .replace(CHARACTER_CODE, (_, hex?: string, short?: string, long?: string, octal?: string) =>
      characterOf(
        octal === undefined ? parseInt(hex ?? short ?? long ?? "", 16) : parseInt(octal, 8),
      ),
    )
    .replace(/\\\r?\n/g, "")
    .replace(/["'\\]/g, "");

const SHELL_SUBSTITUTION = /\$\([^()]*\)|`[^`]*`|\$\{[^{}]*\}|\$(?:\w+|[@*#?!$-])/g;

const CHARACTER_CHECK =
  /((?:^|[;&|\n])[^\S\n]*case\s+\S+\s+in\s+)(?:[*?]|\[[!^][\w.-]+\])+(?=\s*(?:\|\s*(?:(?:""|'')\s*)?)?\))/g;

const besideCharacterChecks = (line: string): string => line.replace(CHARACTER_CHECK, "$1");

const lineGuarded = (command: string, guarded: ReadonlySet<string>): boolean => {
  const line = besideCharacterChecks(besideNodePatterns(command).toLowerCase());
  const joined = besideCharacterChecks(asShellJoins(command).toLowerCase());
  const named = [line, joined].some(
    (each) => [...guarded].some((name) => each.includes(name)) || globsGuarded(each, guarded),
  );
  const completed = joined.replace(SHELL_SUBSTITUTION, "*");
  const hidden = new Set([...guarded].filter((name) => name.startsWith(".")));
  return (
    named ||
    globsGuarded(completed, guarded, MIN_SPELLED_BY_SUBSTITUTION) ||
    globsGuarded(completed, hidden, MIN_SPELLED_OF_HIDDEN)
  );
};

const guardedLanding = (path: string): string | undefined => {
  const real = landing(path);
  if (real !== undefined || !exists(path)?.isSymbolicLink()) return real;
  try {
    const target = realpathSync(path);
    const found = lstatSync(target);
    if (found.isSymbolicLink() || (found.isFile() && found.nlink > 1)) return undefined;
    return target;
  } catch {
    return undefined;
  }
};

const namedPaths = (call: Json, keys: ReadonlyArray<string>) => {
  const input = record(call["rawInput"]);
  return [
    ...records(call["locations"]).map((at) => at["path"]),
    ...keys.map((key) => input[key]),
  ].filter((path): path is string => typeof path === "string" && path !== "");
};

/**
 * Whether a call that may change files touches one of the `guarded` folders, whose contents the
 * agent loads as its own config: its `command` line names one, as it stands or as the shell would
 * join it (quotes, backslashes and `$'…'` codes read), or a variable completes a name (`conf$x`), or
 * matches `spelling`, or has a shell glob step that would match one (`antigravity-own*`, `.agen?s`; a step of wildcards
 * alone names nothing in particular and, as in the shell, only a step starting with a dot matches a
 * name that does), a path it names (its `locations`
 * and its input's `keys`) runs through one, cannot be resolved safely, or a writing
 * call, or one of kind `other` with no command line, names no path at all.
 */
export const touchesGuarded = (
  call: Json,
  roots: ReadonlyArray<string>,
  keys: ReadonlyArray<string>,
  guarded: ReadonlyArray<string>,
  command?: string,
  spelling?: (line: string) => boolean,
): boolean => {
  if (guarded.length === 0) return false;
  const names = new Set(guarded.map((name) => name.toLowerCase()));
  if (command !== undefined && lineGuarded(command, names)) return true;
  if (command !== undefined && spelling !== undefined) {
    const stripped = command.replace(/\\\r?\n|["'\\]/g, "");
    if ([stripped, asShellJoins(command)].some(spelling)) return true;
  }
  const kind = text(call["kind"]) ?? "other";
  if (kind === "execute" || READING_KINDS.has(kind)) return false;
  const named = namedPaths(call, keys);
  if (named.length === 0)
    return WRITING_KINDS.has(kind) || (kind === "other" && command === undefined);
  const cwd = roots[0] ?? "/";
  return named.some((path) => {
    const absolute = resolve(cwd, path);
    const real = guardedLanding(absolute);
    return (
      inGuarded(path, names) ||
      inGuarded(absolute, names) ||
      real === undefined ||
      inGuarded(real, names)
    );
  });
};

/** What Gram reads from a permission request to answer it itself. */
export interface CallFacts {
  /** The call is one of Gram's own app tools, whose registry raises its own card. */
  readonly appTool: boolean;
  /** The command line of a call that runs one. */
  readonly command: string | undefined;
  /** The input keys the agent names an edited path by. */
  readonly editKeys?: ReadonlyArray<string>;
  /** The agent's own auto mode asks the person about what it won't run, so Gram shows that. */
  readonly autoAsks?: boolean;
  /** Folders the agent loads its own config from, so a change in one shows its card outside Bypass. */
  readonly guarded?: ReadonlyArray<string>;
  /** The command line `guarded` is looked for in, when not `command` as it stands. */
  readonly guardedLine?: string | undefined;
  /** A way to a guarded folder that spells none of its `guarded` names. */
  readonly guardedSpelling?: (line: string) => boolean;
}

/**
 * The answer Gram gives a permission request itself, without a card: Gram's own app tools go
 * through, as their registry raises its own card where one is needed; `dontAsk` refuses, edits
 * inside the thread's folders (`roots`, `editWithin`) go through in `acceptEdits`, and a mode that
 * would have run the call unasked lets it through when the outward gate doesn't ask about it, any
 * call carrying a command line being a command whatever its kind. A change to a `guarded` folder
 * shows its card outside Bypass.
 * `undefined` shows the card.
 */
export const answerItself = (
  mode: PermissionMode,
  gate: OutwardGate | undefined,
  call: Json,
  roots: ReadonlyArray<string>,
  facts: CallFacts,
): "allow" | "deny" | undefined => {
  if (facts.appTool) return "allow";
  if (mode === "dontAsk") return "deny";
  const keys = [...EDIT_PATH_KEYS, ...(facts.editKeys ?? [])];
  if (
    mode !== "bypassPermissions" &&
    touchesGuarded(
      call,
      roots,
      keys,
      facts.guarded ?? [],
      facts.guardedLine ?? facts.command,
      facts.guardedSpelling,
    )
  )
    return undefined;
  const kind = text(call["kind"]) ?? "other";
  if (mode === "acceptEdits" && kind === "edit" && editWithin(call, roots, facts.editKeys))
    return "allow";
  if (mode !== "bypassPermissions" && mode !== "auto") return undefined;
  if (gate === undefined) return mode === "auto" && facts.autoAsks === true ? undefined : "allow";
  if (facts.command === undefined) {
    const opaque =
      (facts.guarded?.length ?? 0) > 0 &&
      (kind === "other" || WRITING_KINDS.has(kind)) &&
      namedPaths(call, keys).length === 0;
    return kind === "execute" || opaque ? undefined : "allow";
  }
  return gateAsks(gate, outwardKind(facts.command)) ? undefined : "allow";
};
