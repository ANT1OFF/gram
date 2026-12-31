import type { BackgroundTask, HostId, ThreadId } from "@gram/contracts";
import type { HostSessionOpened } from "@gram/contracts/host";
import type * as Effect from "effect/Effect";
import type { CostSession } from "./cost-ledger.ts";

/**
 * A session of this machine's host kept running after Gram quits, as the app records it, so the
 * Gram that opens next can follow it on from where this one left it.
 */
export interface KeptSession {
  readonly threadId: ThreadId;
  readonly handle: string;
  readonly opened: HostSessionOpened;
  /**
   * The host's last event this Gram handled with the agent at rest (between turns): what it has
   * confirmed. The next Gram replays everything after it, the open turn whole.
   */
  readonly confirmed: number;
  /**
   * The host's last event this Gram handled at all, in a turn too. What it stored covers the events
   * up to here, so of those the next Gram hears again only the later ones are new.
   */
  readonly handled?: number | undefined;
  /** The joined machine it runs on; absent for this machine's own host. */
  readonly machine?: HostId | undefined;
  /** The disk that machine ran on when it opened (`HostHello.diskId`), when it said one. */
  readonly disk?: string | undefined;
  /** Where the count of its cost stood at `confirmed`. */
  readonly cost?: CostSession | undefined;
  readonly background?:
    | {
        readonly tasks: readonly BackgroundTask[];
        readonly subagents: readonly string[];
      }
    | undefined;
}

/** What opening a session needs to keep it across this Gram's restart, and to take one up. */
export interface KeepSessions {
  readonly hooks: KeepHooks;
  /** The survivor of `threadId` on `machine` (this machine's own host when absent), once. */
  readonly take: (threadId: ThreadId, machine?: HostId) => KeptSession | undefined;
}

/** What the session about to open for `threadId` keeps by, and the one it takes up, if any. */
export const keepFor = (keep: KeepSessions | undefined, threadId?: ThreadId, machine?: HostId) => {
  if (keep === undefined) return undefined;
  const attach = threadId === undefined ? undefined : keep.take(threadId, machine);
  return {
    hooks: keep.hooks,
    ...(attach === undefined ? {} : { attach }),
    ...(machine === undefined ? {} : { machine }),
  };
};

/** How a session in a kept-running host tells the app's record of it how it stands. */
export interface KeepHooks {
  readonly record: (kept: KeptSession) => void;
  /** Notes a session's `KeptSession.handled`, recorded now and then, and as this Gram quits. */
  readonly progress: (threadId: ThreadId, handle: string, handled: number) => void;
  readonly forget: (threadId: ThreadId, handle: string) => void;
  /** Waits until what was recorded outlives this Gram: only then may a host let its events go. */
  readonly saved?: Effect.Effect<void>;
  /** True once the app is quitting: its sessions are left running, not closed. */
  readonly detaching: () => boolean;
}
