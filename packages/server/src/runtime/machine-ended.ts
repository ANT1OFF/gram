import type { AgentEvent } from "@gram/contracts";
import { REATTACH_WITHIN_MS } from "../host/following-sessions.ts";

/**
 * The event a joined machine's session ends with when the machine came back without it: its host
 * restarted (an update, a reboot, a crash), and the agent with it. The runtime can resume the
 * conversation there (`restartedMachine`).
 */
export const machineRestartedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} restarted, and the agent with it.`,
  restartedMachine: machine,
});

/**
 * The event a joined machine's session ends with when the machine came back without it on another
 * disk (`HostSessionsConnection.replaced`): a new machine under the same key, its folders not there
 * until a resume puts them back. Lost, not restarted: the conversation isn't carried on there.
 */
export const machineReplacedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} came back on a new disk, without the session, so the agent stopped with it.`,
  lostMachine: machine,
});

/**
 * The event a joined machine's session ends with when the machine was being replaced and came back
 * on the same disk without the session: the conversation carries on there, as after a restart.
 */
export const machineMovedEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} was replaced, and the agent stopped with it.`,
  restartedMachine: machine,
  moved: true,
});

/**
 * The event a joined machine's session ends with when the machine was being replaced and didn't
 * come back within the time a move is waited for.
 */
export const machineMoveTimedOutEnded = (machine: string, withinMs: number): AgentEvent => ({
  type: "ended",
  reason: `${machine} was stopped or replaced and didn't come back within ${Math.round(
    withinMs / 60_000,
  )} minutes, so the agent stopped with it.`,
  lostMachine: machine,
});

/** The event a joined machine's session ends with when the machine didn't come back in time. */
export const machineAwayEnded = (machine: string): AgentEvent => ({
  type: "ended",
  reason: `${machine} stopped or restarted and didn't come back within ${Math.round(
    REATTACH_WITHIN_MS / 60_000,
  )} minutes, so the agent stopped with it.`,
  lostMachine: machine,
});
