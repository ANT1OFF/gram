import type { CarriedSessionRef, Thread, ThreadRelocated } from "@gram/contracts";
import * as nodePath from "node:path";

/** The session of `thread` a host can carry in `cwd`, or why it can't. */
export const carriedRefOf = (thread: Thread, cwd: string): CarriedSessionRef | string => {
  const agent = thread.model.agent;
  if (agent !== "claude" && agent !== "codex")
    return "its agent's conversation isn't one Gram carries between machines";
  if (thread.agentSessionId === undefined || thread.agentSessionUnused === true)
    return "it had no conversation yet";
  if (thread.model.profileId !== undefined || thread.codexHome === "gateway")
    return "a gateway profile's conversations stay on the machine they ran on";
  return {
    agent,
    sessionId: thread.agentSessionId,
    cwd,
    ...(agent === "codex" && thread.codexHome !== undefined ? { home: thread.codexHome } : {}),
  };
};

export type Held = NonNullable<ThreadRelocated["earlierHeld"]>[number];
export type HeldFolder = Held["folders"][number];

/**
 * Every machine a thread's moves still owe, the latest move's first (`sourceHeld`), then those
 * that moved on before a session opened (`earlierHeld`).
 */
export const heldOf = (thread: Thread): ReadonlyArray<Held> => {
  const moved = thread.relocated;
  if (moved === undefined) return [];
  const ref = carriedRefOf(thread, moved.fromPath);
  const latest: ReadonlyArray<Held> =
    moved.sourceHeld === undefined
      ? []
      : [
          {
            fromHost: moved.fromHost,
            folders: moved.sourceHeld,
            ...(moved.session === "carried" && typeof ref !== "string" ? { session: ref } : {}),
          },
        ];
  return [...latest, ...(moved.earlierHeld ?? [])];
};

/** A folder name a move makes: plain, never one that a path could read as a way out. */
export const PLAIN_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Where a thread's folder on this computer may be made or removed by a move. */
export const inWorktreesOf = (repoRoot: string, cwd: string): boolean =>
  nodePath.resolve(nodePath.dirname(cwd)) === nodePath.resolve(repoRoot, ".worktrees") &&
  PLAIN_FOLDER.test(nodePath.basename(cwd));
