import { MACHINE_LOST_DURING_MAX, type ThreadId } from "@gram/contracts";
import type { MachineComputeIncident } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { EventHub } from "../events/event-hub.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "./thread-runtimes-shape.ts";
import * as Predicate from "effect/Predicate";

/** The `noticeKeys` key of the note a resume after a lost machine starts with. */
export const MACHINE_LOST_KEY = "machine-lost";

export const computeLossReason = (incident: MachineComputeIncident | undefined): string => {
  if (incident === undefined) return "";
  if (incident.kind === "oom-killed")
    return " The machine provider reported that the worker container was killed for running out of memory.";
  switch (incident.resource) {
    case "memory":
      return " The machine provider reported that the worker was evicted because the node ran low on memory.";
    case "ephemeral-storage":
      return " The machine provider reported that the worker was evicted because the node ran low on temporary disk space.";
    case "pid":
      return " The machine provider reported that the worker was evicted because the node ran low on process IDs.";
    default:
      return " The machine provider reported that the worker was evicted.";
  }
};

export const computeRecoveryNote = (incident: MachineComputeIncident | undefined): string =>
  computeLossReason(incident) +
  (incident?.kind === "oom-killed"
    ? " Reduce the command's scope or concurrency before retrying a memory-intensive step."
    : "");

/** The note the resumed turn starts with, in Gram's words. */
export const machineLostText = (machine: string, during?: string): string =>
  `Note: ${machine}, the machine this session runs on, was lost and your last turn was cut off` +
  (during === undefined ? "" : ` while \`${during}\` ran`) +
  ". Same conversation, resumed. Check for missing edits and see whether shells, background tasks " +
  "and subagents finished, stopped or are still running. Before you replay anything, check " +
  "git status, the PR, what an outside call did. Rerun only what is confirmed not done or safe " +
  "to repeat, then carry on.";

/** What a tool call the loss cut off ends with: it was stopped, how it ended is unknown. */
export const machineLostToolText = (machine: string): string =>
  `Interrupted: Gram lost contact with ${machine} while this ran. Its result is unknown.`;

/** The command of the first cut-off tool call that ran one, as the machine-lost card shows it. */
export const commandDuring = (inputs: ReadonlyArray<unknown>): string | undefined => {
  for (const input of inputs) {
    if (!Predicate.isObject(input)) continue;
    const command = input["command"];
    if (typeof command !== "string") continue;
    const line = command.replace(/\s+/g, " ").trim();
    if (line === "") continue;
    return line.length <= MACHINE_LOST_DURING_MAX
      ? line
      : `${line.slice(0, MACHINE_LOST_DURING_MAX - 1).trimEnd()}…`;
  }
  return undefined;
};

/**
 * Resumes a thread whose machine was lost under it (`Thread.machineIncident`, or a `lastError` from
 * before it that says so): the same conversation is sent the note above, and the incident is
 * cleared, as a resume clears it; a failure of the resumed turn on a machine still away sets it
 * again. `text` takes the note's place. False, and nothing sent, when no lost machine cut it off.
 */
export const resumeAfterMachineLost = (
  store: Pick<ThreadStore["Service"], "getThread" | "updateThread">,
  runtimes: Pick<ThreadRuntimesShape, "sendNotice">,
  threadId: ThreadId,
  text?: string,
) =>
  Effect.gen(function* () {
    const thread = yield* store.getThread(threadId);
    const lost = thread.machineIncident ?? thread.lastError?.machineLost;
    if (lost === undefined) return false;
    yield* runtimes.sendNotice(threadId, MACHINE_LOST_KEY, {
      text: text ?? machineLostText(lost.machine, lost.during),
      author: "server",
      wordsFrom: [],
    });
    const resumedAt = thread.machineIncident?.at ?? lost.at ?? thread.lastError?.at;
    const next = yield* store
      .updateThread(threadId, (current) => {
        const { machineIncident: incident, lastError: error, ...rest } = current;
        if (incident !== undefined && incident.at !== resumedAt)
          return {
            ...rest,
            machineIncident: incident,
            ...(error === undefined ? {} : { lastError: error }),
          };
        if (error === undefined) return rest;
        const { machineLost: _, ...plain } = error;
        return { ...rest, lastError: plain };
      })
      .pipe(Effect.orDie);
    const hub = yield* Effect.serviceOption(EventHub);
    if (Option.isSome(hub)) yield* hub.value.publish({ type: "thread.upsert", thread: next });
    return true;
  });
