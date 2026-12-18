import { closeSync, fsyncSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentKind } from "@gram/contracts";
import * as Predicate from "effect/Predicate";
import { APP_TOOLS_SERVER_NAME } from "./app-tools.ts";
import {
  commandCount,
  outwardActions,
  outwardHedges,
  pushedBranch,
  type OutwardAction,
} from "./outward.ts";

/**
 * What one step of a turn does outwardly: an `OutwardAction` the outward gate names a command line
 * by, `unreadable` for a line the gate can't read, `remote` for another command GitHub reacts to
 * (named in `name`), or `gram` for one of Gram's own tools that reaches outside (named in `name`).
 */
export type OutwardDoing = OutwardAction | "unreadable" | "remote" | "gram";

/** One outward thing a tool call starts, as Gram can tell it from the call alone. */
export interface OutwardStart {
  readonly doing: OutwardDoing;
  /** `remote`: the program and subcommand, `gh pr comment`; `gram`: the tool, `merge_when_ready`. */
  readonly name?: string;
  /** A push whose line names its destination branch (`pushedBranch`). */
  readonly branch?: string;
  /** A Gram tool's `pr`: a number, `owner/repo#N` or a URL. */
  readonly pr?: string;
  /** Its line runs more than one command, so the line's exit status needn't be this step's. */
  readonly compound?: true;
  /** Its command only says what it would do (`--dry-run`, `git push -n`): a clean exit does nothing. */
  readonly dryRun?: true;
  /** A `gh pr merge --auto`: a clean exit only asks GitHub to merge once the PR is ready. */
  readonly autoMerge?: true;
}

/** Tool names a shell command line runs under, in every harness Gram drives. */
export const SHELL_TOOL = /bash|shell|exec|command|terminal/i;

/** Commands that change what GitHub says about a pull request, by an ordinary spelling. */
export const REMOTE_COMMAND =
  /\bgit\s+(?:-\S+(?:\s+[^\s-]\S*)?\s+)*push\b|\bgh\s+pr\s+(?:create|merge|ready|close|reopen|comment|review|edit|update-branch)\b|\bgh\s+(?:run\s+rerun|workflow\s+run)\b/;

const MAX_SCAN = 8_192;

const GRAM_OUTWARD_TOOLS: ReadonlySet<string> = new Set([
  "merge_when_ready",
  "set_auto_merge",
  "pr_reply_to_thread",
  "pr_resolve_thread",
  "pr_request_rereview",
  "rerun_failed_jobs",
  "report_issue",
  "reply",
]);

const GRAM_PREFIX = `mcp__${APP_TOOLS_SERVER_NAME}__`;

/** The command line a shell tool call runs, or `undefined` for any other call. */
export const shellCommandOf = (toolName: string, input: unknown): string | undefined => {
  if (!SHELL_TOOL.test(toolName) || !Predicate.isObject(input)) return undefined;
  const command = input["command"];
  return typeof command === "string" ? command : undefined;
};

const remoteCommandName = (command: string): string | undefined => {
  const match = REMOTE_COMMAND.exec(command.slice(0, MAX_SCAN));
  if (match === null) return undefined;
  return match[0].startsWith("git") ? "git push" : match[0].replace(/\s+/g, " ");
};

const prOf = (input: unknown): string | undefined => {
  const pr = Predicate.isObject(input) ? input["pr"] : undefined;
  if (typeof pr === "number" && Number.isInteger(pr)) return String(pr);
  return typeof pr === "string" && pr.length <= 200 && /^[\w./#:-]+$/.test(pr) ? pr : undefined;
};

/**
 * What a tool call starts outwardly, by what Gram can read of it: each thing its command line does
 * by the outward gate's reading (`outwardActions`), another command GitHub reacts to, or one of
 * Gram's own outward tools. Nothing of a command line is kept beyond its program and subcommand
 * and the branch it names. Empty says only that Gram recognised nothing: a script, an interpreter,
 * `gh api`, another connector or an alias can still reach outside.
 */
export const outwardStarts = (toolName: string, input: unknown): ReadonlyArray<OutwardStart> => {
  if (toolName.startsWith(GRAM_PREFIX)) {
    const tool = toolName.slice(GRAM_PREFIX.length);
    if (!GRAM_OUTWARD_TOOLS.has(tool)) return [];
    const pr = prOf(input);
    return [{ doing: "gram", name: tool, ...(pr === undefined ? {} : { pr }) }];
  }
  const command = shellCommandOf(toolName, input);
  if (command === undefined) return [];
  const compound = commandCount(command) > 1 ? { compound: true as const } : {};
  const actions = outwardActions(command);
  if (actions === undefined) return [{ doing: "unreadable", ...compound }];
  if (actions.length > 0) {
    const branch = actions.includes("push") ? pushedBranch(command) : undefined;
    const hedges = outwardHedges(command);
    return actions.map((doing) => ({
      doing,
      ...(doing === "push" && branch !== undefined ? { branch } : {}),
      ...compound,
      ...(hedges.dryRun.has(doing) ? { dryRun: true as const } : {}),
      ...(doing === "pr.merge" && hedges.autoMerge ? { autoMerge: true as const } : {}),
    }));
  }
  const name = remoteCommandName(command);
  return name === undefined ? [] : [{ doing: "remote", name, ...compound }];
};

/**
 * A line of a session's outward log (`OpenSessionOptions.outwardLog`): `opened`, said whenever the
 * session starts or changes whether it sees every outward command before it runs (`logs`); or a
 * `started` call, written before the session lets it run.
 */
export type OutwardLogLine =
  | {
      readonly kind: "opened";
      readonly agent: AgentKind;
      readonly logs: boolean;
      readonly at: number;
    }
  | {
      readonly kind: "started";
      readonly call: string;
      readonly steps: ReadonlyArray<OutwardStart>;
      readonly at: number;
    };

/**
 * Appends `line` to `file` and flushes it to disk before returning: an open, one write, an fsync
 * and a close, about a millisecond on an SSD. A write that fails removes the file, so whoever reads
 * it finds no log rather than one that missed a step.
 */
export const appendOutwardLog = (file: string, line: OutwardLogLine): boolean => {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fd = openSync(file, "a", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(line)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    try {
      rmSync(file, { force: true });
    } catch (_aLogLeftIsReadOnlyByItsTimes) {}
    return false;
  }
};

/**
 * The outward log of a session opened with `outwardLog`: `opened` says whether it sees each
 * outward command before it runs; `starting` records a call's outward steps, flushed, before it
 * may run. Both do nothing without a log. Once a write fails, or reading a call throws, the
 * session writes nothing more, so a later `opened` line can't make a log with a step missing read
 * as whole again.
 */
export const outwardLogFor = (file: string | undefined, agent: AgentKind) => {
  let broken = file === undefined;
  const append = (line: OutwardLogLine) => {
    if (broken || file === undefined) return;
    if (!appendOutwardLog(file, line)) broken = true;
  };
  return {
    opened: (logs: boolean, at = Date.now()) => append({ kind: "opened", agent, logs, at }),
    starting: (call: string, toolName: string, input: unknown, at = Date.now()) => {
      if (broken || file === undefined) return;
      let steps: ReadonlyArray<OutwardStart>;
      try {
        steps = outwardStarts(toolName, input);
      } catch {
        broken = true;
        try {
          rmSync(file, { force: true });
        } catch (_aLogLeftIsReadOnlyByItsTimes) {}
        return;
      }
      if (steps.length > 0) append({ kind: "started", call, steps, at });
    },
  };
};
