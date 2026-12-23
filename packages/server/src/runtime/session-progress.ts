import type { AgentEvent } from "@gram/contracts";
import type { KeptSession } from "./kept-session.ts";

const AT_REST: ReadonlySet<string> = new Set(["idle", "error", "starting"]);

const startsReply = (event: AgentEvent): boolean =>
  event.type === "chunk" &&
  event.chunk.type === "start" &&
  event.chunk.messageMetadata?.parentToolUseId === undefined;

const turnStateAfter = (event: AgentEvent, inTurn: boolean): boolean =>
  event.type === "turnEnd"
    ? false
    : event.type === "status"
      ? !AT_REST.has(event.status)
      : inTurn || startsReply(event);

/** How far this Gram has come in a kept session's events, by the host's own numbers. */
export interface SessionProgress {
  /** `KeptSession.confirmed`: a turn's events count from its reply's start, or its status. */
  readonly confirmed: () => number;
  /** `KeptSession.handled`. */
  readonly handled: () => number;
  /** The session's next event came, the host's number `seq`. */
  readonly read: (event: AgentEvent, seq: number) => void;
  /** Its first `count` events are handled: whether that confirms more of them. */
  readonly handle: (count: number) => boolean;
}

/** Follows a session from its start, or from where the last Gram left it (`attach`). */
export const sessionProgress = (
  attach: Pick<KeptSession, "confirmed" | "handled"> | undefined,
): SessionProgress => {
  let confirmed = attach?.confirmed ?? 0;
  let handled = Math.max(confirmed, attach?.handled ?? 0);
  let inTurn = attach !== undefined;
  let read = 0;
  let done = 0;
  const pending: Array<{ readonly host: number; readonly atRest: boolean }> = [];
  return {
    confirmed: () => confirmed,
    handled: () => handled,
    read: (event, seq) => {
      read += 1;
      inTurn = turnStateAfter(event, inTurn);
      pending.push({ host: seq, atRest: !inTurn });
    },
    handle: (count) => {
      const before = confirmed;
      for (; done < Math.min(count, read); done += 1) {
        const { host, atRest } = pending.shift()!;
        handled = Math.max(handled, host);
        if (atRest) confirmed = host;
      }
      return confirmed !== before;
    },
  };
};
