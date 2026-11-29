import type { CarriedSessionRef, HostId, Thread, ThreadId, ThreadStatus } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";

export interface MoveOwedDeps {
  readonly hosts: Pick<RemoteHostsShape, "connection" | "list">;
  readonly store: Pick<ThreadStore["Service"], "getThread">;
  readonly runtimes: Pick<ThreadRuntimesShape, "startSession" | "status" | "updateThread">;
}

const TIDY_WITHIN = "2 minutes";
const OPENS_WITHIN_MS = 90_000;
const LOOK_EVERY = "250 millis";

const OPEN: ReadonlySet<ThreadStatus> = new Set(["idle", "running", "needsApproval", "needsInput"]);
const NEVER_OPENED: ReadonlySet<ThreadStatus> = new Set(["error", "ended"]);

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

/**
 * What a moved thread still owes the machine it left (`ThreadRelocated.sourceHeld`): its folders
 * there, and its conversation's files when the machine it moved to took them. Removed only once
 * a session of the thread is open where it is now, so the machine it left holds everything until
 * the other is seen to work; a conversation the new machine's agent didn't find stays where it
 * was. The debt is on the thread's record, so it is paid by whoever looks next (`release`).
 */
export const makeMoveOwed = (deps: MoveOwedDeps) => {
  const nameOf = (id: HostId) => deps.hosts.list().find((each) => each.id === id)?.name ?? id;

  const release = (threadId: ThreadId): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const thread = yield* deps.store.getThread(threadId);
      const moved = thread.relocated;
      const held = moved?.sourceHeld;
      if (moved === undefined || held === undefined) return undefined;
      const from = nameOf(moved.fromHost);
      const status = yield* deps.runtimes.status(threadId);
      if (!OPEN.has(status))
        return `Its session isn't open on ${moved.to} yet, so ${from} still holds its folders until it is.`;
      const source = yield* deps.hosts.connection(moved.fromHost).pipe(Effect.option);
      if (source._tag === "None")
        return `${from} can't be reached now, so it still holds the thread's folders; they go once it is back.`;
      const left: Array<{ readonly cwd: string; readonly repoRoot: string }> = [];
      for (const folder of held)
        yield* source.value.worktrees
          .remove({
            repoPath: folder.repoRoot,
            worktreeDir: folder.cwd,
            force: true,
            openCheckouts: [],
          })
          .pipe(
            Effect.timeout(TIDY_WITHIN),
            Effect.catch(() => Effect.sync(() => void left.push(folder))),
          );
      const ref = carriedRefOf(thread, moved.fromPath);
      const taken = moved.session === "carried" && typeof ref !== "string";
      if (taken)
        yield* (
          source.value.sessionCarry
            ?.drop({ ...ref, threadId })
            .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore) ?? Effect.void
        );
      yield* deps.runtimes
        .updateThread(threadId, (now) => {
          if (now.relocated === undefined || now.relocated.at !== moved.at) return now;
          const { sourceHeld: _paid, ...rest } = now.relocated;
          return { ...now, relocated: left.length === 0 ? rest : { ...rest, sourceHeld: left } };
        })
        .pipe(Effect.ignore);
      return left.length === 0
        ? undefined
        : `${from} still holds ${left.map((each) => each.cwd).join(", ")}: it couldn't be removed there.`;
    }).pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined)));

  const releaseAfterOpening = (threadId: ThreadId): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      yield* deps.runtimes.startSession(threadId).pipe(Effect.ignore);
      const settled = Effect.gen(function* () {
        for (;;) {
          const status = yield* deps.runtimes.status(threadId);
          if (OPEN.has(status) || NEVER_OPENED.has(status)) return;
          yield* Effect.sleep(LOOK_EVERY);
        }
      });
      yield* settled.pipe(Effect.timeout(OPENS_WITHIN_MS), Effect.ignore);
      return yield* release(threadId);
    }).pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined)));

  return { release, releaseAfterOpening };
};
