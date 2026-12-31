import type { Thread } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { personKey } from "../embedding/person.ts";
import { readableByOfWorkspace } from "../embedding/readable-by.ts";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes-shape.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ofThread } from "../persistence/words-sources.ts";
import { SharedFolders, type SharedNotice } from "../shared/shared-folders.ts";

/**
 * Tells a workspace's orchestrator (a note in its next digest, which wakes it) and the person who
 * may read the workspace (a notification on the orchestrator's thread) what its shared folder's
 * sync found: a limit near or hit, files held back, deletes refused; the weekly tidy line goes to
 * the orchestrator alone, with whatever digest comes next. One about a thread's own write is also told to that thread, as a
 * notice from Gram. `SharedFolders` says each
 * once per change of state; this only carries it, as a paused orchestration is told.
 */
export const tellSharedNotice = (
  orchestration: Pick<Orchestration["Service"], "listWorkspaces" | "addNote" | "noteQuietly">,
  hub: Pick<EventHub["Service"], "publish" | "publishTo">,
  notice: SharedNotice,
  runtimes?: Pick<ThreadRuntimesShape, "sendNotice">,
  threads: Effect.Effect<ReadonlyArray<Pick<Thread, "id" | "workspaceId">>> = Effect.succeed([]),
) =>
  Effect.gen(function* () {
    if (notice.threadId !== undefined && notice.toThread !== undefined && runtimes !== undefined)
      yield* runtimes
        .sendNotice(
          notice.threadId,
          `shared-${notice.kind}`,
          { text: notice.toThread, author: "server" },
          { steer: true },
        )
        .pipe(Effect.ignore);
    const state = (yield* orchestration.listWorkspaces).find(
      (candidate) => candidate.workspace.id === notice.workspaceId,
    );
    if (state === undefined) return;
    const holder = state.workspace.orchestratorThreadId;
    const writers =
      notice.threadId === undefined
        ? (yield* threads).filter((each) => each.workspaceId === notice.workspaceId)
        : [{ id: notice.threadId }];
    const mayHaveNamedItsFiles =
      notice.kind === "bytes"
        ? []
        : [...(holder === undefined ? [] : [holder]), ...writers.map(({ id }) => id)].map(ofThread);
    if (notice.kind === "tidy")
      return yield* orchestration.noteQuietly(
        notice.workspaceId,
        notice.text,
        [],
        mayHaveNamedItsFiles,
      );
    yield* orchestration.addNote(
      notice.workspaceId,
      notice.text,
      notice.title,
      undefined,
      mayHaveNamedItsFiles,
    );
    const event = {
      type: "notify" as const,
      kind: notice.level === "limit" ? ("error" as const) : ("info" as const),
      title: `${notice.title} (${state.workspace.name})`,
      body: notice.text,
      ...(holder === undefined ? {} : { threadId: holder }),
    };
    const reader = readableByOfWorkspace(notice.workspaceId, holder);
    yield* reader === undefined ? hub.publish(event) : hub.publishTo(personKey(reader), event);
  });

/** Carries `SharedFolders.notices` to each workspace's orchestrator and the app. */
export const SharedNoticesLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const folders = yield* SharedFolders;
    const orchestration = yield* Orchestration;
    const hub = yield* EventHub;
    const runtimes = Option.getOrUndefined(yield* Effect.serviceOption(ThreadRuntimes));
    const { listThreads } = yield* ThreadStore;
    yield* folders.notices.pipe(
      Stream.runForEach((notice) =>
        tellSharedNotice(orchestration, hub, notice, runtimes, listThreads).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("shared folder: a notice wasn't told").pipe(
              Effect.annotateLogs({
                workspaceId: notice.workspaceId,
                kind: notice.kind,
                cause: Cause.pretty(cause),
              }),
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);
