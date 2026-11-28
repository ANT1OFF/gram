import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

const PATH_TOOLS = new Set([
  "Read",
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
  "NotebookRead",
  "Glob",
  "Grep",
  "LS",
]);

const PATH_RULE = /^([A-Za-z]+)\((.*)\)$/s;

/**
 * A deny rule from the settings of the repo at `root`, as it would read in that repo's own session:
 * a path relative to the project (`./x`, `/x`, `x/y`) becomes absolute under `root`, a bare name
 * (`*.pem`) matches at any depth under it, and an absolute or home path, a command or a tool stays
 * as it is, since it meant the same in any session.
 */
export const rebaseDenyRule = (rule: string, root: string): string => {
  const match = PATH_RULE.exec(rule);
  const tool = match?.[1];
  const spec = match?.[2];
  if (tool === undefined || spec === undefined || !PATH_TOOLS.has(tool)) return rule;
  if (spec.startsWith("//") || spec.startsWith("~") || !root.startsWith("/")) return rule;
  const rel = spec.startsWith("./") ? spec.slice(2) : spec.startsWith("/") ? spec.slice(1) : spec;
  const anchored =
    spec.startsWith("./") || spec.startsWith("/") || rel.replace(/\/$/, "").includes("/");
  const base = root.replace(/\/+$/, "");
  return `${tool}(/${base}/${anchored ? "" : "**/"}${rel})`;
};

const denyOf = (settings: unknown): ReadonlyArray<string> => {
  if (typeof settings !== "object" || settings === null) return [];
  const permissions = (settings as { readonly permissions?: unknown }).permissions;
  if (typeof permissions !== "object" || permissions === null) return [];
  const deny = (permissions as { readonly deny?: unknown }).deny;
  return Array.isArray(deny) ? deny.filter((rule): rule is string => typeof rule === "string") : [];
};

const inside = (path: string, root: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/**
 * The deny rules of the folders a session works in beside `cwd`, from each one's checked-in
 * `.claude/settings.json`, rebased onto that folder. Claude reads project settings from `cwd` only,
 * so without them a repo attached to a session keeps none of its own deny rules. Allow rules and
 * hooks aren't taken: another repo's hooks are commands this session never agreed to run.
 */
export const attachedDenyRules = async (
  cwd: string,
  folders: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> => {
  const rules = await Promise.all(
    folders
      .filter((folder) => !inside(folder, cwd))
      .map(async (folder) => {
        const text = await readFile(join(folder, ".claude", "settings.json"), "utf8").catch(
          () => undefined,
        );
        if (text === undefined) return [];
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          return [];
        }
        return denyOf(parsed).map((rule) => rebaseDenyRule(rule, folder));
      }),
  );
  return [...new Set(rules.flat())];
};

/** The flag settings that carry `folders`' deny rules into a session opened in `cwd`; none without any. */
export const attachedDenySettings = async (cwd: string, folders: ReadonlyArray<string>) => {
  const deny = await attachedDenyRules(cwd, folders);
  return deny.length === 0 ? {} : { permissions: { deny: [...deny] } };
};

/**
 * The flag settings' `permissions` once `folders` are the session's, live. A key passed to
 * `applyFlagSettings` replaces its earlier value whole, so the deny rules go with the folders.
 */
export const addedPermissions = async (cwd: string, folders: ReadonlyArray<string>) => {
  const deny = await attachedDenyRules(cwd, folders);
  return { additionalDirectories: [...folders], ...(deny.length === 0 ? {} : { deny: [...deny] }) };
};
