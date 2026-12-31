import { machineLostToolText } from "./machine-lost.ts";
import { type AfterMachineRestart, machineRestartToolText } from "./machine-restart.ts";

/** Why a session ended under its tool calls, as `cutToolText` says it of each. */
export interface CutBy {
  /** The calls whose cards stay open, when the turn only waited for an answer. */
  readonly waitedFor: ReadonlySet<string | undefined> | undefined;
  readonly restart: AfterMachineRestart | undefined;
  readonly lostMachine: string | undefined;
  readonly killed: string | undefined;
}

/** What each tool call the end cut off ends with; none when nothing did. */
export const cutToolText = ({
  waitedFor,
  restart,
  lostMachine,
  killed,
}: CutBy): ((toolCallId: string) => string) | undefined => {
  if (waitedFor !== undefined)
    return (id) =>
      waitedFor.has(id)
        ? "Not run yet: the machine stopped while this waited for an answer."
        : "Interrupted: the machine stopped while this thread waited for an answer. The outcome of this call is unknown.";
  if (restart !== undefined) return () => machineRestartToolText(restart.machine, restart.moved);
  if (lostMachine !== undefined) return () => machineLostToolText(lostMachine);
  if (killed !== undefined)
    return () => `Interrupted: ${killed} The outcome of this call is unknown.`;
  return undefined;
};
