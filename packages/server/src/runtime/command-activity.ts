import { fieldsOf, type GramUIMessageChunk, type HostId, type ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { InFlight, Runtime } from "./runtime-state.ts";

const isCommand = (part: Readonly<Record<string, unknown>> | undefined): boolean =>
  typeof fieldsOf(part?.["input"]).get("command") === "string";

const isRunningCommand = (part: Readonly<Record<string, unknown>> | undefined): boolean =>
  (part?.["state"] === "input-available" ||
    (part?.["state"] === "output-available" && part["preliminary"] === true)) &&
  isCommand(part);

const hasRunningCommand = ({ accumulator }: Pick<InFlight, "accumulator">): boolean =>
  [...accumulator.unfinishedTools(), ...accumulator.preliminaryTools()].some((tool) =>
    isCommand(accumulator.toolPart(tool)),
  );

type CommandLane = Pick<InFlight, "commandHost" | "accumulator">;
type CommandHistory = Pick<Runtime, "commandEnds">;

const rememberClosedCommand = (rt: CommandHistory, lane: CommandLane) => {
  const host = lane.commandHost;
  if (host === undefined) return Effect.void;
  return Effect.map(Clock.currentTimeMillis, (at) => {
    (rt.commandEnds ??= new Map()).set(host, at);
  });
};

/** Remember a completed command after its message or turn has left the runtime's open feed. */
export const rememberCommandResult = (
  rt: CommandHistory,
  lane: CommandLane,
  chunk: GramUIMessageChunk,
) => {
  const final =
    (chunk.type === "tool-output-available" && chunk.preliminary !== true) ||
    chunk.type === "tool-output-error";
  return final && isRunningCommand(lane.accumulator.toolPart(chunk.toolCallId))
    ? rememberClosedCommand(rt, lane)
    : Effect.void;
};

/** Keep the last possible activity when Gram retires a lane without a final tool result. */
export const rememberClosedLane = (rt: CommandHistory, lane: CommandLane) =>
  hasRunningCommand(lane) ? rememberClosedCommand(rt, lane) : Effect.void;

/** Threads whose commands overlap a sample window, including replies that have already closed. */
export const commandThreadsOn = (
  runtimes: Iterable<
    Pick<Runtime, "threadId" | "commandEnds"> & {
      readonly open: ReadonlyMap<unknown, CommandLane>;
    }
  >,
  host: HostId,
  since: number,
): ReadonlyArray<ThreadId> => {
  const busy: ThreadId[] = [];
  for (const rt of runtimes) {
    if (
      (rt.commandEnds?.get(host) ?? -Infinity) >= since ||
      [...rt.open.values()].some((lane) => lane.commandHost === host && hasRunningCommand(lane))
    )
      busy.push(rt.threadId);
  }
  return busy;
};
