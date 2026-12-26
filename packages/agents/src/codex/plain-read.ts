import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ConfigReadResponse } from "./protocol/v2/ConfigReadResponse.ts";
import type { ServerRequest } from "./protocol/ServerRequest.ts";

const READS: ReadonlySet<string> = new Set([
  "cat",
  "find",
  "grep",
  "head",
  "ls",
  "nl",
  "pwd",
  "rg",
  "sed",
  "tail",
  "wc",
]);

const FIND_ACTS = /^-(?:exec|ok|delete|fprint|fls)/;
const RG_RUNS = /^--(?:pre|hostname-bin|search-zip)|^-[^-]*z/;
const SED_PRINTS = /^\d+(?:,(?:\d+|\$))?p$/;

const LITERAL_WORD = /(?:[\w./,:=@%+-]|'[^'\n]*'|"[^"$`\\!\n]*")+/y;
const BETWEEN = /[ \t]*(\|\||&&|\||;)[ \t]*|[ \t]+/y;

const literalCommandsOf = (script: string): Array<Array<string>> | undefined => {
  const text = script.trim();
  const commands: Array<Array<string>> = [[]];
  let at = 0;
  while (at < text.length) {
    LITERAL_WORD.lastIndex = at;
    const word = LITERAL_WORD.exec(text)?.[0];
    if (word === undefined) return undefined;
    commands
      .at(-1)!
      .push(word.replace(/'([^']*)'|"([^"]*)"/g, (_, a?: string, b?: string) => a ?? b ?? ""));
    at = LITERAL_WORD.lastIndex;
    if (at === text.length) break;
    BETWEEN.lastIndex = at;
    const between = BETWEEN.exec(text);
    if (between === null) return undefined;
    if (between[1] !== undefined) commands.push([]);
    at = BETWEEN.lastIndex;
  }
  return commands.every((words) => words.length > 0) ? commands : undefined;
};

const reads = ([program = "", ...args]: ReadonlyArray<string>): boolean => {
  if (!READS.has(program)) return false;
  if (program === "find") return !args.some((arg) => FIND_ACTS.test(arg));
  if (program === "rg") return !args.some((arg) => RG_RUNS.test(arg));
  if (program === "sed") {
    const [quiet, print, ...files] = args;
    return (
      quiet === "-n" && SED_PRINTS.test(print ?? "") && !files.some((file) => file.startsWith("-"))
    );
  }
  return true;
};

/**
 * Whether `command`, as Codex's approval request gives it (`/bin/bash -lc '…'`), only prints files,
 * their names or their matching lines. A short list of programs in plain words and pipes: a
 * redirection, an expansion, a glob or a program that isn't on the list is no plain read.
 */
export const isPlainRead = (command: string): boolean => {
  const shell = /^(?:\/(?:usr\/)?bin\/)?(?:bash|zsh|sh) -l?c (.*)$/s.exec(command.trim());
  const given = shell === null ? undefined : literalCommandsOf(shell[1]!);
  const script =
    shell === null ? command : given?.length === 1 && given[0]!.length === 1 ? given[0]![0]! : "";
  return literalCommandsOf(script)?.every(reads) === true && script.trim() !== "";
};

/** Whether `request` asks to run one plain read and nothing beyond it. */
export const asksPlainRead = (request: ServerRequest): boolean => {
  if (request.method !== "item/commandExecution/requestApproval") return false;
  const p = request.params;
  return (
    p.kind === "command" &&
    typeof p.command === "string" &&
    (p.networkApprovalContext ?? null) === null &&
    (p.additionalPermissions ?? null) === null &&
    isPlainRead(p.command)
  );
};

const hasRules = (folder: string): boolean => {
  try {
    return readdirSync(join(folder, "rules")).some((name) => name.endsWith(".rules"));
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ENOENT");
  }
};

/**
 * Whether Codex asks about every command under `untrusted` for a `config/read` with layers: no
 * folder it loads holds exec-policy rules, since an allow rule ("always allow") runs its command
 * with no request. No when Codex didn't say which folders it loads.
 */
export const asksAboutEverything = (read: ConfigReadResponse): boolean => {
  const layers = Array.isArray(read.layers) ? read.layers.map((layer) => layer.name) : [];
  return (
    layers.some((name) => name.type === "user") &&
    layers.every((name) =>
      name.type === "project"
        ? !hasRules(name.dotCodexFolder)
        : name.type === "user" || name.type === "system"
          ? !hasRules(dirname(name.file))
          : true,
    )
  );
};
