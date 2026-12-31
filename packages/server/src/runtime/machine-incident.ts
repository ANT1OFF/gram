import type { MachineIncident, Thread, ThreadError } from "@gram/contracts";

/** A session a joined machine took with it (`EndedEvent.lostMachine`): which, and what ran. */
export interface MachineLostNote {
  readonly machine: string;
  readonly during?: string;
  readonly background?: true;
}

/**
 * The thread's machine incident after a failure at `at`: `lost` when the failure was a session the
 * machine took with it, `away` when the machine is offline now, and otherwise the one it had,
 * which only a completed turn or a resume clears. Never goes back from `lost` to `away`.
 */
export const incidentAfter = (
  thread: Pick<Thread, "machineIncident" | "savedWork" | "lastError">,
  at: number,
  lost: MachineLostNote | undefined,
  away: string | undefined,
): MachineIncident | undefined => {
  const legacy = thread.lastError?.machineLost;
  const kept: MachineIncident | undefined =
    thread.machineIncident ??
    (legacy === undefined
      ? undefined
      : {
          at: legacy.at ?? thread.lastError!.at,
          machine: legacy.machine,
          state: "lost",
          ...(legacy.during === undefined ? {} : { during: legacy.during }),
        });
  const machine = lost?.machine ?? away;
  if (machine === undefined) return kept;
  const state = lost !== undefined || kept?.state === "lost" ? "lost" : "away";
  if (kept !== undefined && kept.machine === machine) {
    const during = kept.during ?? lost?.during;
    return {
      ...kept,
      state,
      ...(during === undefined ? {} : { during }),
      ...(lost?.background === undefined ? {} : { background: lost.background }),
    };
  }
  return {
    at,
    machine,
    state,
    ...(thread.savedWork === undefined ? {} : { saved: thread.savedWork.at }),
    ...(lost?.during === undefined ? {} : { during: lost.during }),
    ...(lost?.background === undefined ? {} : { background: lost.background }),
  };
};

/** `error` as kept while `incident` lasts: it says the machine was lost, and since when. */
export const withIncident = (
  error: ThreadError,
  incident: MachineIncident | undefined,
): ThreadError =>
  incident === undefined
    ? error
    : {
        ...error,
        machineLost: {
          machine: incident.machine,
          ...(incident.during === undefined ? {} : { during: incident.during }),
          at: incident.at,
        },
      };

/** The thread with `error` kept and its machine's incident after it; with neither, once cleared. */
export const withError = (
  thread: Thread,
  error: ThreadError | undefined,
  at: number,
  lost: MachineLostNote | undefined,
  away: string | undefined,
): Thread => {
  const { lastError: _, machineIncident: __, ...rest } = thread;
  if (error === undefined) return rest;
  const incident = incidentAfter(thread, at, lost, away);
  return {
    ...rest,
    lastError: withIncident(error, incident),
    ...(incident === undefined ? {} : { machineIncident: incident }),
  };
};
