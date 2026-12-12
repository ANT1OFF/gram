import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { copilotShimProblem, writeCopilotShim } from "./gh-shim.ts";

import type { CopilotHome } from "./runtime.ts";

type EntryKind = "missing" | "file" | "directory" | "link" | "other";

const codeOf = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";

const kindOf = (path: string): EntryKind => {
  try {
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) return "link";
    if (entry.isFile()) return "file";
    return entry.isDirectory() ? "directory" : "other";
  } catch (error) {
    return codeOf(error) === "ENOENT" ? "missing" : "other";
  }
};

const linkTarget = (path: string) => {
  try {
    return ` to ${readlinkSync(path)}`;
  } catch {
    return "";
  }
};

const folderProblem = (path: string, what: string): string | undefined => {
  const kind = kindOf(path);
  if (kind === "missing" || kind === "directory") return undefined;
  return kind === "link"
    ? `${what} ${path} is a link${linkTarget(path)}, not a folder of Gram's own. Remove the link to use Copilot.`
    : `${what} ${path} isn't a folder Gram can use. Remove it to use Copilot.`;
};

const credentialProblem = (home: CopilotHome): string | undefined => {
  const kind = kindOf(home.credentialFile);
  if (kind === "missing" || kind === "file") return undefined;
  return kind === "link"
    ? `${home.credentialFile} is a link${linkTarget(home.credentialFile)}, which Gram didn't make, so Copilot's sign-in may be kept there. Remove the link and the file it points to.`
    : `${home.credentialFile} isn't a file, so Gram can't keep or remove Copilot's sign-in there. Remove it.`;
};

/**
 * Makes the home's folders, readable by the person alone, and writes Gram's `gh`
 * (`COPILOT_GH_SHIM`). Never through a link: where the home or one of its folders is anything but
 * a folder of Gram's own, nothing is made and `copilotHomeProblem` says why. Never throws.
 */
export const prepareCopilotHome = (home: CopilotHome): CopilotHome => {
  for (const folder of [home.root, home.ghConfig, home.ghShim]) {
    if (folderProblem(folder, "") !== undefined) return home;
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    } catch {
      return home;
    }
  }
  if (process.platform === "win32") return home;
  try {
    writeCopilotShim(home);
  } catch {
    return home;
  }
  return home;
};

const setsProxyOrCertificates = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(setsProxyOrCertificates);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, inner]) => /proxy|cert/i.test(key) || setsProxyOrCertificates(inner),
  );
};

const SETTINGS_FILES = ["settings.json", "settings.local.json"] as const;
const FOREIGN_FILES = new Set(["managed-settings.json", "host-settings.json", "providers.json"]);
const SETTINGS_MAX_BYTES = 64 * 1024;

const settingsProblem = (file: string): string | undefined => {
  const kind = kindOf(file);
  if (kind === "missing") return undefined;
  let parsed: unknown;
  try {
    if (kind !== "file" || lstatSync(file).size > SETTINGS_MAX_BYTES) throw new Error("unusable");
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return `Gram's Copilot home holds ${file}, which Copilot can't use as settings. Remove it to use Copilot.`;
  }
  return setsProxyOrCertificates(parsed)
    ? `Gram's Copilot home holds ${file}, which sets a proxy or certificates Gram didn't. Remove it to use Copilot.`
    : undefined;
};

/**
 * Why no runtime may start in `home`, or `undefined` when it holds only what Gram and the runtime
 * keep:
 * - the home, its `gh` folders and its `cache` folder must be folders of Gram's own, not links, and its `gh` the one
 *   Gram wrote (`COPILOT_GH_SHIM`);
 * - the runtime's `config.json`, which holds the sign-in, must be a plain file or absent;
 * - Gram writes none of the runtime's other config files, so a `*-config.json` (MCP or LSP
 *   servers the runtime would start before Gram can turn them off), managed or host settings,
 *   providers, or a settings file that sets a proxy or certificates came from something else.
 *
 * Gram never reads `config.json`. Never throws.
 */
export const copilotHomeProblem = (home: CopilotHome): string | undefined => {
  const folder =
    folderProblem(home.root, "Gram's Copilot home") ??
    folderProblem(home.ghConfig, "Gram's empty gh folder") ??
    folderProblem(cacheFolder(home), "Gram's Copilot cache") ??
    copilotShimProblem(home);
  if (folder !== undefined) return folder;
  const credential = credentialProblem(home);
  if (credential !== undefined) return credential;
  let names: ReadonlyArray<string>;
  try {
    names = kindOf(home.root) === "directory" ? readdirSync(home.root) : [];
  } catch {
    return `Gram can't read its Copilot home, ${home.root}.`;
  }
  const foreign = names.find((name) => name.endsWith("-config.json") || FOREIGN_FILES.has(name));
  if (foreign !== undefined)
    return `Gram's Copilot home holds ${join(home.root, foreign)}, which Gram didn't write and Copilot would act on. Remove it to use Copilot.`;
  for (const name of SETTINGS_FILES) {
    const problem = settingsProblem(join(home.root, name));
    if (problem !== undefined) return problem;
  }
  return undefined;
};

/** Whether Copilot's sign-in is gone from Gram's home, or why Gram couldn't remove it. */
export type CredentialRemoval =
  | { readonly gone: true }
  | { readonly gone: false; readonly problem: string };

/**
 * Deletes the runtime's `config.json` from Gram's Copilot home and checks it is gone, without
 * reading it and without following a link: a home that is a link, or a `config.json` that is a
 * link, a folder or anything but a plain file, is left alone and named instead. Call it only once
 * no runtime runs in the home, or one could write it back. Never throws.
 *
 * That holds for links already in place. Node has no `unlinkat`, so the delete goes by path: a
 * process already racing renames inside Gram's data folder can swap a link in between the check
 * and the delete, and then a `config.json` outside is deleted (about 1 in 100 tries under a tight
 * rename loop). Such a process could delete that file itself.
 */
export const removeCopilotCredential = (home: CopilotHome): CredentialRemoval => {
  const problem = folderProblem(home.root, "Gram's Copilot home") ?? credentialProblem(home);
  if (problem !== undefined) return { gone: false, problem };
  if (kindOf(home.credentialFile) === "missing") return { gone: true };
  let failure = "";
  try {
    unlinkSync(home.credentialFile);
  } catch (error) {
    failure = ` (${codeOf(error) || "it can't be deleted"})`;
  }
  return kindOf(home.credentialFile) === "missing"
    ? { gone: true }
    : {
        gone: false,
        problem: `Gram couldn't remove Copilot's sign-in from ${home.credentialFile}${failure}. Delete that file to finish signing out; Copilot stays off until it's gone.`,
      };
};

/** Whether `home` holds a `config.json` (or anything at its path), without following a link. */
export const copilotCredentialPresent = (home: CopilotHome): boolean =>
  kindOf(home.credentialFile) !== "missing";

const cacheFolder = (home: CopilotHome) => join(home.root, "cache");

/** The runtime's cache of who is signed in and on which plan, in Gram's Copilot home. No token. */
export const copilotUserCacheFiles = (home: CopilotHome): ReadonlyArray<string> => {
  const file = join(cacheFolder(home), "copilot-user-cache.json");
  return [file, `${file}.lock`];
};

/**
 * Deletes the runtime's user cache (`copilotUserCacheFiles`), which names the account and its plan,
 * so nothing in Gram's Copilot home names who was signed in. Only plain files are deleted, never
 * through a link: not when the home or its `cache` folder is a link either. Best effort: never
 * throws.
 */
export const removeCopilotUserCache = (home: CopilotHome): void => {
  if (
    folderProblem(home.root, "") !== undefined ||
    folderProblem(cacheFolder(home), "") !== undefined
  )
    return;
  for (const file of copilotUserCacheFiles(home)) {
    if (kindOf(file) !== "file") continue;
    try {
      unlinkSync(file);
    } catch {
      continue;
    }
  }
};
