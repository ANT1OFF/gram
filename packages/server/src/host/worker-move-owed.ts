import {
  type CarriedSessionRef,
  type HostId,
  hostOf,
  type HostUnavailable,
  isLocalHost,
  type Thread,
  type ThreadId,
  type ThreadRelocated,
  type ThreadStatus,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStore } from "../persistence/thread-store.ts";
import { usedCheckoutPaths } from "../runtime/create-in-checkout.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import type { MoveEnd } from "./move-end.ts";
import type { RemoteHostsShape } from "./remote-hosts.ts";

export interface MoveOwedDeps {
  readonly hosts: Pick<RemoteHostsShape, "list">;
  /** The end of a move on a machine (`moveEndsOf`): its host's connection, or this computer's. */
  readonly endOf: (id: HostId) => Effect.Effect<MoveEnd, HostUnavailable>;
  readonly store: Pick<ThreadStore["Service"], "getThread" | "listThreads">;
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

type Held = NonNullable<ThreadRelocated["earlierHeld"]>[number];
type HeldFolder = Held["folders"][number];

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

/**
 * What a moved thread still owes the machines it left (`ThreadRelocated.sourceHeld`, and
 * `earlierHeld` for moves it made before a session opened): its folders there, and its
 * conversation's files when the machine it moved to took them. Removed only once a session of the
 * thread is open where it is now, so a machine it left holds everything until the other is seen
 * to work; a conversation the new machine's agent didn't find stays where it was. A folder a
 * thread uses there now, another one or this one back again, is never removed: the debt for it is
 * dropped. Nor is a conversation on a machine the thread is on again, where it is the live one (a
 * session's files are found by its id, wherever they are filed). `reclaim` pays, once the thread
 * is claimed for a move back to a machine it left, what is owed there: the folders are an older
 * copy of the work it brings (one would hold its branch, which git checks out once), and so is
 * the conversation, which would make the machine refuse the newer one. The debt is on the thread's record, so it is paid by whoever looks next (`release`).
 */
export const makeMoveOwed = (deps: MoveOwedDeps) => {
  const nameOf = (id: HostId) =>
    isLocalHost({ hostId: id })
      ? "this computer"
      : (deps.hosts.list().find((each) => each.id === id)?.name ?? id);

  const pay = (thread: Thread, held: Held, threads: ReadonlyArray<Thread>) =>
    Effect.gen(function* () {
      const source = yield* deps.endOf(held.fromHost).pipe(Effect.option);
      if (source._tag === "None") return { held, away: true };
      const used = usedCheckoutPaths(threads, held.fromHost);
      const left: Array<HeldFolder> = [];
      for (const folder of held.folders) {
        if (used.includes(folder.cwd)) continue;
        yield* source.value.worktrees
          .remove({
            repoPath: folder.repoRoot,
            worktreeDir: folder.cwd,
            force: true,
            openCheckouts: used,
          })
          .pipe(
            Effect.timeout(TIDY_WITHIN),
            Effect.catch(() => Effect.sync(() => void left.push(folder))),
          );
      }
      const here = [thread.checkout, ...(thread.extraCheckouts ?? [])].some(
        (folder) => hostOf(folder) === held.fromHost,
      );
      if (held.session !== undefined && !here)
        yield* (
          source.value.sessionCarry
            ?.drop({ ...held.session, threadId: thread.id })
            .pipe(Effect.timeout(TIDY_WITHIN), Effect.ignore) ?? Effect.void
        );
      return { held: left.length === 0 ? undefined : { ...held, folders: left }, away: false };
    });

  const payWhere = (thread: Thread, pick: (held: Held) => boolean) =>
    Effect.gen(function* () {
      const moved = thread.relocated!;
      const threads = yield* deps.store.listThreads;
      const paid: Array<{ readonly held: Held | undefined; readonly away: boolean }> = [];
      for (const held of heldOf(thread))
        paid.push(pick(held) ? yield* pay(thread, held, threads) : { held, away: false });
      const [latest, ...earlier] = moved.sourceHeld === undefined ? [undefined, ...paid] : paid;
      const earlierLeft = earlier.flatMap((each) => (each?.held === undefined ? [] : [each.held]));
      yield* deps.runtimes
        .updateThread(thread.id, (now) => {
          if (now.relocated === undefined || now.relocated.at !== moved.at) return now;
          const { sourceHeld: _paid, earlierHeld: _before, ...rest } = now.relocated;
          return {
            ...now,
            relocated: {
              ...rest,
              ...(latest?.held === undefined ? {} : { sourceHeld: latest.held.folders }),
              ...(earlierLeft.length === 0 ? {} : { earlierHeld: earlierLeft }),
            },
          };
        })
        .pipe(Effect.ignore);
      return paid.flatMap((each) => (each.held === undefined ? [] : [each]));
    });

  const release = (threadId: ThreadId): Effect.Effect<string | undefined> =>
    Effect.gen(function* () {
      const thread = yield* deps.store.getThread(threadId);
      const moved = thread.relocated;
      const owed = heldOf(thread);
      if (moved === undefined || owed.length === 0) return undefined;
      const status = yield* deps.runtimes.status(threadId);
      if (!OPEN.has(status))
        return `Its session isn't open on ${moved.to} yet, so ${nameOf(owed[0]!.fromHost)} still holds its folders until it is.`;
      const still = yield* payWhere(thread, () => true);
      if (still.length === 0) return undefined;
      return still
        .map(({ held, away }) =>
          away
            ? `${nameOf(held!.fromHost)} can't be reached now, so it still holds the thread's folders; they go once it is back.`
            : `${nameOf(held!.fromHost)} still holds ${held!.folders.map((each) => each.cwd).join(", ")}: it couldn't be removed there.`,
        )
        .join(" ");
    }).pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined)));

  const reclaim = (threadId: ThreadId, on: HostId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const thread = yield* deps.store.getThread(threadId);
      if (!heldOf(thread).some((held) => held.fromHost === on)) return;
      yield* payWhere(thread, (held) => held.fromHost === on);
    }).pipe(Effect.catchCause(() => Effect.void));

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

  return { release, releaseAfterOpening, reclaim };
};
