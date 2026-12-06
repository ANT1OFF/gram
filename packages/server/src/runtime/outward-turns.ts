import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { outwardActions } from "@gram/agents";
import { AgentKind, type GramUIMessageChunk, ThreadId, TurnId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { DAY_MS } from "../zone-time.ts";
import { remoteCommandName, shellCommandOf } from "./remote-commands.ts";

/**
 * What one step of a turn did outwardly: an `OutwardAction` the outward gate names a command line
 * by, `unreadable` for a line the gate can't read (it leans outward), `remote` for another command
 * GitHub reacts to (`touchesRemote`, named in `name`), or `gram` for one of Gram's own tools that
 * reaches outside (named in `name`).
 */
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
 * How a step ended, as its tool call's result said: `done` went through, `failed`, `refused` at
 * its approval, `unclear` (the call ended, but not in a way that says how this step went: it ran
 * in the background, or a command of several steps failed), or `open`, no result before the turn
 * was cut off.
 */
export const OutwardResult = Schema.Literals(["done", "failed", "refused", "unclear", "open"]);
export type OutwardResult = typeof OutwardResult.Type;

export const OutwardStep = Schema.Struct({
  /** The tool call it ran in, to settle it by. Never shown. */
  call: Schema.String,
  doing: OutwardDoing,
  /** `remote`: the program and subcommand, `gh pr comment`; `gram`: the tool, `merge_when_ready`. */
  name: Schema.optionalKey(Schema.String),
  /** A push: the branch the thread's checkout was on. */
  branch: Schema.optionalKey(Schema.String),
  /** A Gram tool's `pr`: a number, `owner/repo#N` or a URL. */
  pr: Schema.optionalKey(Schema.String),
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
  /**
   * The turn handed work to a subagent whose tool calls its harness doesn't stream to Gram, so
   * something outward may have run unseen.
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

/** How many outward steps one turn keeps; the rest are counted. */
export const OUTWARD_STEPS_KEPT = 20;

/** How long a record nothing touched is kept: past this its turn is long past telling of. */
export const OUTWARD_KEEP_MS = 7 * DAY_MS;

const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(["Task", "Agent", "codex_agent"]);

const GRAM_OUTWARD_TOOLS: ReadonlySet<string> = new Set([
  "merge_when_ready",
  "set_auto_merge",
  "pr_reply_to_thread",
  "pr_request_rereview",
  "rerun_failed_jobs",
  "report_issue",
  "reply",
]);

const GRAM_PREFIX = "mcp__gram__";

const prOf = (input: unknown): string | undefined => {
  const pr = Predicate.isObject(input) ? input["pr"] : undefined;
  if (typeof pr === "number" && Number.isInteger(pr)) return String(pr);
  return typeof pr === "string" && pr.length <= 200 && /^[\w./#:-]+$/.test(pr) ? pr : undefined;
};

/** One outward thing a tool call starts, before it has a result. */
export type OutwardStart = Pick<OutwardStep, "doing" | "name" | "pr">;

/**
 * What a tool call starts outwardly: each thing its command line does by the outward gate's reading
 * (`outwardActions`), another command GitHub reacts to (`remoteCommandName`), or one of Gram's own
 * outward tools. Nothing of the command line is kept beyond the program and subcommand.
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
  const actions = outwardActions(command);
  if (actions === undefined) return [{ doing: "unreadable" }];
  if (actions.length > 0) return actions.map((doing) => ({ doing }));
  const name = remoteCommandName(command);
  return name === undefined ? [] : [{ doing: "remote", name }];
};

/** Whether a tool call hands the turn's work to a subagent. */
export const handsOff = (toolName: string): boolean => SUBAGENT_TOOLS.has(toolName);

const ranInBackground = (input: unknown): boolean =>
  Predicate.isObject(input) && input["run_in_background"] === true;

/**
 * How a tool call's last chunk says it went, or `undefined` for a chunk that doesn't end one. An
 * exit code the adapter reports with an output counts as a failure when it isn't zero.
 */
export const outwardResultOf = (chunk: GramUIMessageChunk): OutwardResult | undefined => {
  switch (chunk.type) {
    case "tool-output-available": {
      if (chunk.preliminary === true) return undefined;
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

export interface OutwardTurnsShape {
  /**
   * A turn began on `agent`: the thread's record is this turn's from now on, with nothing in it. A
   * turn Gram adopts again (a session that outlived it) keeps what it had.
   */
  readonly begin: (threadId: ThreadId, turnId: TurnId, agent: AgentKind, now: number) => void;
  /**
   * A tool call started in the turn: its outward steps (`outwardStarts`) are kept, open until it
   * ends, a push with the branch its checkout was on. `blind`: it handed work to a subagent whose
   * calls the session doesn't stream to Gram, so the record no longer covers the turn.
   */
  readonly toolStarted: (
    threadId: ThreadId,
    turnId: TurnId,
    call: {
      readonly id: string;
      readonly input: unknown;
      readonly started: ReadonlyArray<OutwardStart>;
      readonly blind: boolean;
      readonly branch: string | undefined;
    },
    now: number,
  ) => void;
  /** A tool call ended with `result`: its steps take it, a step of a failed multi-step call `unclear`. */
  readonly toolEnded: (
    threadId: ThreadId,
    call: string,
    result: OutwardResult,
    now: number,
  ) => void;
  /** The turn ended while Gram was there to see it: there is nothing to tell of, so it goes. */
  readonly end: (threadId: ThreadId, turnId: TurnId) => void;
  /** The thread was archived: its record goes. */
  readonly forget: (threadId: ThreadId) => void;
  /**
   * The record, as this boot read it, of `threadId`'s turn among `cut`, the turns the previous run
   * was cut off in; `undefined` when it has none there, or none was kept or could be read.
   */
  readonly cutTurn: (
    threadId: ThreadId,
    cut: ReadonlyArray<{ readonly threadId: ThreadId; readonly id: TurnId }>,
  ) => OutwardTurn | undefined;
}

const read = (file: string, now: number): Map<ThreadId, OutwardTurn> => {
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

const recordOver = (
  live: Map<ThreadId, OutwardTurn>,
  booted: ReadonlyMap<ThreadId, OutwardTurn>,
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
  return {
    begin: (threadId, turnId, agent, now) => {
      if (live.get(threadId)?.turnId === turnId) return;
      live.set(threadId, { turnId, agent, steps: [], at: now });
      save();
    },
    toolStarted: (threadId, turnId, call, now) =>
      change(threadId, (turn) => {
        if (turn.turnId !== turnId || turn.steps.some((step) => step.call === call.id)) return turn;
        if (call.started.length === 0 && (!call.blind || turn.blind === true)) return turn;
        const steps = call.started.map((step): OutwardStep => ({
          call: call.id,
          ...step,
          ...(step.doing === "push" && call.branch !== undefined ? { branch: call.branch } : {}),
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
          (step.background === true && result === "done") ||
          (mine.length > 1 && result === "failed")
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
    forget: (threadId) => change(threadId, () => undefined),
    cutTurn: (threadId, cut) => {
      const turn = booted.get(threadId);
      return cut.some((each) => each.threadId === threadId && each.id === turn?.turnId)
        ? turn
        : undefined;
    },
  };
};

/**
 * The record kept in `file`, read once here: what it held when this boot read it answers
 * `cutTurn`, and goes on being kept until each thread's next turn replaces it. A write that fails
 * removes the file, so a later boot finds no record rather than one that missed a step.
 */
export const outwardTurnsAt = (file: string, now: number): OutwardTurnsShape => {
  const booted = read(file, now);
  const live = new Map(booted);
  return recordOver(live, booted, () => {
    try {
      if (live.size === 0) rmSync(file, { force: true });
      else {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(live)), { mode: 0o600 });
        renameSync(`${file}.tmp`, file);
      }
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
    return recordOver(new Map(), new Map(), () => {});
  }

  /** The record in Gram's data folder. */
  static layer(dataDir: string): Layer.Layer<OutwardTurns> {
    return Layer.effect(
      OutwardTurns,
      Effect.map(Clock.currentTimeMillis, (now) =>
        outwardTurnsAt(join(dataDir, "outward-turns.json"), now),
      ),
    );
  }
}
