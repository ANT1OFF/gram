import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { OutwardStart } from "@gram/agents";
import { AgentKind, type GramUIMessageChunk, ThreadId, TurnId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { DAY_MS } from "../zone-time.ts";

export const OutwardDoing = Schema.Literals([
  "push",
  "pr.open",
  "pr.merge",
  "pr.close",
  "release",
  "workflow.run",
  "repo.delete",
  "unreadable",
  "remote",
  "gram",
]);
export type OutwardDoing = typeof OutwardDoing.Type;

/**
 * How a step ended, as its tool call's result said: `done` exited cleanly, `failed`, `refused` at
 * its approval, `unclear` (the call ended, but its result can't speak for this step: its line ran
 * other commands, it ran or was moved to the background, it was a dry run, or a call of several
 * steps failed), or `open`, no result before the turn was cut off.
 */
export const OutwardResult = Schema.Literals(["done", "failed", "refused", "unclear", "open"]);
export type OutwardResult = typeof OutwardResult.Type;

export const OutwardStep = Schema.Struct({
  /** The tool call it ran in, to settle it by. Never shown. */
  call: Schema.String,
  doing: OutwardDoing,
  /** `remote`: the program and subcommand, `gh pr comment`; `gram`: the tool, `merge_when_ready`. */
  name: Schema.optionalKey(Schema.String),
  /** A push: the branch its command line named, never one guessed from the checkout. */
  branch: Schema.optionalKey(Schema.String),
  /** A Gram tool's `pr`: a number, `owner/repo#N` or a URL. */
  pr: Schema.optionalKey(Schema.String),
  /** Its line ran other commands too, so the line's exit status isn't this step's. */
  compound: Schema.optionalKey(Schema.Literal(true)),
  /** Its command only said what it would do (`--dry-run`, `git push -n`). */
  dryRun: Schema.optionalKey(Schema.Literal(true)),
  /** A `gh pr merge --auto`: it only asked GitHub to merge once the PR is ready. */
  autoMerge: Schema.optionalKey(Schema.Literal(true)),
  /** It ran in the background, so its call returned before it finished. */
  background: Schema.optionalKey(Schema.Literal(true)),
  at: Schema.Number,
  result: OutwardResult,
});
export type OutwardStep = typeof OutwardStep.Type;

/** One thread's open turn as the record keeps it. */
export const OutwardTurn = Schema.Struct({
  turnId: TurnId,
  /** The harness the turn ran on: one that can act without Gram seeing it isn't covered. */
  agent: AgentKind,
  /** When it began, so the session's outward log is read from then on. */
  startedAt: Schema.Number,
  /** Its session ran on this machine, whose outward log Gram can read. */
  local: Schema.Boolean,
  /**
   * Gram lost sight of part of the turn: it handed work to a subagent whose calls its harness
   * doesn't stream, or Gram quit and left the session running in its host.
   */
  blind: Schema.optionalKey(Schema.Literal(true)),
  steps: Schema.Array(OutwardStep),
  /** Outward steps past `OUTWARD_STEPS_KEPT`, counted but not kept. */
  more: Schema.optionalKey(Schema.Number),
  /** When it last changed; a record untouched for `OUTWARD_KEEP_MS` is dropped at load. */
  at: Schema.Number,
});
export type OutwardTurn = typeof OutwardTurn.Type;

const OutwardFile = Schema.Record(ThreadId, OutwardTurn);
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(OutwardFile));

const StartStep = Schema.Struct({
  doing: OutwardDoing,
  name: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  pr: Schema.optionalKey(Schema.String),
  compound: Schema.optionalKey(Schema.Literal(true)),
  dryRun: Schema.optionalKey(Schema.Literal(true)),
  autoMerge: Schema.optionalKey(Schema.Literal(true)),
});
const LogLine = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("opened"),
    agent: AgentKind,
    logs: Schema.Boolean,
    at: Schema.Number,
  }),
  Schema.Struct({
    kind: Schema.Literal("started"),
    call: Schema.String,
    steps: Schema.Array(StartStep),
    at: Schema.Number,
  }),
]);
type LogLine = typeof LogLine.Type;
const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(LogLine));

/** How many outward steps one turn keeps; the rest are counted. */
export const OUTWARD_STEPS_KEPT = 20;

/** How long a record nothing touched is kept: past this its turn is long past telling of. */
export const OUTWARD_KEEP_MS = 7 * DAY_MS;

const ANTIGRAVITY_SUBAGENT_TOOLS = ["invoke_subagent", "run_workflow", "swarm", "send_message"];

const SUBAGENT_TOOLS: ReadonlySet<string> = new Set([
  "Task",
  "Agent",
  "Workflow",
  "codex_agent",
  ...ANTIGRAVITY_SUBAGENT_TOOLS,
]);

/** Whether a tool call hands the turn's work to a subagent. */
export const handsOff = (toolName: string): boolean => SUBAGENT_TOOLS.has(toolName);

const ranInBackground = (input: unknown): boolean =>
  Predicate.isObject(input) && input["run_in_background"] === true;

const LEFT_RUNNING = /moved to the background|running in (?:the )?background/i;

/**
 * Whether a call's result says the call returned while its command went on running or was cut
 * short: the harness moved it to the background (Claude Code does after its timeout, with a result
 * that isn't an error), or it was interrupted. Its result then says nothing of the command's own.
 */
export const leftRunning = (output: unknown): boolean => {
  if (typeof output === "string") return LEFT_RUNNING.test(output);
  if (!Predicate.isObject(output)) return false;
  return Object.entries(output).some(
    ([key, value]) =>
      ((/background/i.test(key) || key === "interrupted") &&
        value !== undefined &&
        value !== null &&
        value !== false &&
        value !== "") ||
      (typeof value === "string" && LEFT_RUNNING.test(value.slice(0, 2_000))),
  );
};

/**
 * How a tool call's last chunk says it went, or `undefined` for a chunk that doesn't end one. An
 * exit code the adapter reports with an output counts as a failure when it isn't zero.
 */
export const outwardResultOf = (chunk: GramUIMessageChunk): OutwardResult | undefined => {
  switch (chunk.type) {
    case "tool-output-available": {
      if (chunk.preliminary === true) return undefined;
      if (leftRunning(chunk.output)) return "unclear";
      const exit = Predicate.isObject(chunk.output) ? chunk.output["exitCode"] : undefined;
      return typeof exit === "number" && exit !== 0 ? "failed" : "done";
    }
    case "tool-output-error":
    case "tool-input-error":
      return "failed";
    case "tool-output-denied":
      return "refused";
    default:
      return undefined;
  }
};

/** A turn the previous run was cut off in, as `cutTurn` takes it. */
export interface CutRef {
  readonly threadId: ThreadId;
  readonly id: TurnId;
}

export interface OutwardTurnsShape {
  /**
   * A turn began on `agent`, its session on this machine when `local`: the thread's record is this
   * turn's from now on, with nothing in it. A turn Gram adopts again keeps what it had.
   */
  readonly begin: (
    threadId: ThreadId,
    turnId: TurnId,
    agent: AgentKind,
    local: boolean,
    now: number,
  ) => void;
  /**
   * A tool call started in the turn: its outward steps (`outwardStarts`) are kept, open until it
   * ends. `blind`: it handed work to a subagent whose calls the session doesn't stream to Gram.
   */
  readonly toolStarted: (
    threadId: ThreadId,
    turnId: TurnId,
    call: {
      readonly id: string;
      readonly input: unknown;
      readonly started: ReadonlyArray<OutwardStart>;
      readonly blind: boolean;
    },
    now: number,
  ) => void;
  /** A tool call ended with `result`, which its steps take as far as it can speak for them. */
  readonly toolEnded: (
    threadId: ThreadId,
    call: string,
    result: OutwardResult,
    now: number,
  ) => void;
  /** The turn ended while Gram was there to see it: there is nothing to tell of, so it goes. */
  readonly end: (threadId: ThreadId, turnId: TurnId) => void;
  /** Gram quits and leaves its sessions running: from here on it sees none of what they do. */
  readonly blindAll: () => void;
  /** The thread was archived: its record and its sessions' outward log go. */
  readonly forget: (threadId: ThreadId) => void;
  /** The outward log a session of `threadId` on this machine keeps (`OpenSessionOptions.outwardLog`). */
  readonly logFor: (threadId: ThreadId) => string | undefined;
  /**
   * What the record, as this boot read it, covers of `threadId`'s turn among `cut`: its steps,
   * with those its session logged before running and never streamed. `undefined` when it can't
   * speak for the turn: none was kept or could be read, its session ran elsewhere or out of
   * Gram's sight for part of it, or the session didn't log each outward call before it ran.
   */
  readonly cutTurn: (threadId: ThreadId, cut: ReadonlyArray<CutRef>) => OutwardTurn | undefined;
}

const readRecord = (file: string, now: number): Map<ThreadId, OutwardTurn> => {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return new Map();
  }
  const decoded = Option.getOrUndefined(decodeFile(text));
  if (decoded === undefined) return new Map();
  return new Map(
    Object.entries(decoded).flatMap(([threadId, turn]) =>
      now - turn.at < OUTWARD_KEEP_MS ? [[ThreadId.make(threadId), turn] as const] : [],
    ),
  );
};

const takeEachThreadsLog = (dir: string | undefined): Map<ThreadId, ReadonlyArray<LogLine>> => {
  const logs = new Map<ThreadId, ReadonlyArray<LogLine>>();
  if (dir === undefined) return logs;
  let names: ReadonlyArray<string>;
  try {
    names = readdirSync(dir);
  } catch {
    return logs;
  }
  for (const name of names) {
    const file = join(dir, name);
    if (name.endsWith(".jsonl")) {
      try {
        const lines = readFileSync(file, "utf8")
          .split("\n")
          .filter((line) => line !== "")
          .map((line) => Option.getOrUndefined(decodeLine(line)));
        if (lines.every((line) => line !== undefined))
          logs.set(ThreadId.make(name.slice(0, -".jsonl".length)), lines);
      } catch (_unreadIsUncovered) {}
    }
    try {
      rmSync(file, { force: true });
    } catch (_leftForTheNextBoot) {}
  }
  return logs;
};

const everyOpeningLogsFirst = (
  log: ReadonlyArray<LogLine>,
  agent: AgentKind,
  startedAt: number,
): boolean => {
  const opened = log.filter((line) => line.kind === "opened");
  const before = opened.filter((line) => line.at <= startedAt).at(-1);
  const held = [
    ...(before === undefined ? [] : [before]),
    ...opened.filter((l) => l.at > startedAt),
  ];
  return held.length > 0 && held.every((line) => line.logs && line.agent === agent);
};

const withLogged = (
  turn: OutwardTurn,
  log: ReadonlyArray<LogLine>,
  startedAt: number,
): OutwardTurn => {
  const seen = new Set(turn.steps.map((step) => step.call));
  const unstreamed = log.flatMap((line) =>
    line.kind === "started" && line.at >= startedAt && !seen.has(line.call)
      ? line.steps.map((step): OutwardStep => ({
          call: line.call,
          ...step,
          at: line.at,
          result: "open",
        }))
      : [],
  );
  if (unstreamed.length === 0) return turn;
  const room = Math.max(0, OUTWARD_STEPS_KEPT - turn.steps.length);
  const over = unstreamed.length - Math.min(room, unstreamed.length);
  return {
    ...turn,
    steps: [...turn.steps, ...unstreamed.slice(0, room)],
    ...(over > 0 ? { more: (turn.more ?? 0) + over } : {}),
  };
};

const recordOver = (
  live: Map<ThreadId, OutwardTurn>,
  booted: ReadonlyMap<ThreadId, OutwardTurn>,
  logs: ReadonlyMap<ThreadId, ReadonlyArray<LogLine>>,
  logDir: string | undefined,
  save: () => void,
): OutwardTurnsShape => {
  const change = (threadId: ThreadId, f: (turn: OutwardTurn) => OutwardTurn | undefined) => {
    const turn = live.get(threadId);
    if (turn === undefined) return;
    const next = f(turn);
    if (next === turn) return;
    if (next === undefined) live.delete(threadId);
    else live.set(threadId, next);
    save();
  };
  const logFor = (threadId: ThreadId) =>
    logDir === undefined ? undefined : join(logDir, `${threadId}.jsonl`);
  return {
    begin: (threadId, turnId, agent, local, now) => {
      if (live.get(threadId)?.turnId === turnId) return;
      live.set(threadId, { turnId, agent, startedAt: now, local, steps: [], at: now });
      save();
    },
    toolStarted: (threadId, turnId, call, now) =>
      change(threadId, (turn) => {
        if (turn.turnId !== turnId || turn.steps.some((step) => step.call === call.id)) return turn;
        if (call.started.length === 0 && (!call.blind || turn.blind === true)) return turn;
        const steps = call.started.map((step): OutwardStep => ({
          call: call.id,
          ...step,
          ...(ranInBackground(call.input) ? { background: true as const } : {}),
          at: now,
          result: "open",
        }));
        const room = Math.max(0, OUTWARD_STEPS_KEPT - turn.steps.length);
        const over = steps.length - Math.min(room, steps.length);
        return {
          ...turn,
          ...(call.blind || turn.blind === true ? { blind: true as const } : {}),
          steps: [...turn.steps, ...steps.slice(0, room)],
          ...(over > 0 || turn.more !== undefined ? { more: (turn.more ?? 0) + over } : {}),
          at: now,
        };
      }),
    toolEnded: (threadId, call, result, now) =>
      change(threadId, (turn) => {
        const mine = turn.steps.filter((step) => step.call === call && step.result === "open");
        if (mine.length === 0) return turn;
        const settled = (step: OutwardStep): OutwardResult =>
          result === "done" &&
          (step.compound === true || step.background === true || step.dryRun === true)
            ? "unclear"
            : result === "failed" && (mine.length > 1 || step.compound === true)
              ? "unclear"
              : result;
        return {
          ...turn,
          steps: turn.steps.map((step) =>
            step.call === call && step.result === "open"
              ? { ...step, result: settled(step) }
              : step,
          ),
          at: now,
        };
      }),
    end: (threadId, turnId) =>
      change(threadId, (turn) => (turn.turnId === turnId ? undefined : turn)),
    blindAll: () => {
      if (live.size === 0) return;
      for (const [threadId, turn] of live) live.set(threadId, { ...turn, blind: true });
      save();
    },
    forget: (threadId) => {
      change(threadId, () => undefined);
      const log = logFor(threadId);
      if (log === undefined) return;
      try {
        rmSync(log, { force: true });
      } catch (_leftForTheNextBoot) {}
    },
    logFor,
    cutTurn: (threadId, cut) => {
      const turn = booted.get(threadId);
      const ref = cut.find((each) => each.threadId === threadId && each.id === turn?.turnId);
      if (turn === undefined || ref === undefined || turn.blind === true || !turn.local)
        return undefined;
      const log = logs.get(threadId) ?? [];
      if (!everyOpeningLogsFirst(log, turn.agent, turn.startedAt)) return undefined;
      return withLogged(turn, log, turn.startedAt);
    },
  };
};

const writeDurably = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const fd = openSync(`${file}.tmp`, "w", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${file}.tmp`, file);
};

/**
 * The record kept in `file`, with the sessions' outward logs in `logDir`, both read once here:
 * what they held then answers `cutTurn`. Each save is flushed before it returns; one that fails
 * removes the file, so a later boot finds no record rather than one that missed a step.
 */
export const outwardTurnsAt = (file: string, logDir: string, now: number): OutwardTurnsShape => {
  const booted = readRecord(file, now);
  const logs = takeEachThreadsLog(logDir);
  const live = new Map(booted);
  return recordOver(live, booted, logs, logDir, () => {
    try {
      if (live.size === 0) rmSync(file, { force: true });
      else writeDurably(file, JSON.stringify(Object.fromEntries(live)));
    } catch {
      try {
        rmSync(file, { force: true });
      } catch (_leftToTheKeepWindow) {}
    }
  });
};

export class OutwardTurns extends Context.Service<OutwardTurns, OutwardTurnsShape>()(
  "@gram/server/OutwardTurns",
) {
  /** Nothing kept: a cut turn's continuation falls back to telling the worker to check. */
  static off(): OutwardTurnsShape {
    return recordOver(new Map(), new Map(), new Map(), undefined, () => {});
  }

  /** The record and the sessions' outward logs in Gram's data folder. */
  static layer(dataDir: string): Layer.Layer<OutwardTurns> {
    return Layer.effect(
      OutwardTurns,
      Effect.map(Clock.currentTimeMillis, (now) =>
        outwardTurnsAt(join(dataDir, "outward-turns.json"), join(dataDir, "outward-log"), now),
      ),
    );
  }
}
