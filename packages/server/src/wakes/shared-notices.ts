import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { personKey } from "../embedding/person.ts";
import { readableByOfWorkspace } from "../embedding/readable-by.ts";
import { EventHub } from "../events/event-hub.ts";
import { Orchestration } from "../orchestration/service.ts";
import { SharedFolders, type SharedNotice } from "../shared/shared-folders.ts";

/**
 * Tells a workspace's orchestrator (a note in its next digest, which wakes it) and the person who
 * may read the workspace (a notification on the orchestrator's thread) what its shared folder's
 * sync found: a limit near or hit, files held back, deletes refused; the weekly tidy line goes to
 * the orchestrator alone. `SharedFolders` says each
 * once per change of state; this only carries it, as a paused orchestration is told.
 */
export const tellSharedNotice = (
  orchestration: Pick<Orchestration["Service"], "listWorkspaces" | "addNote">,
  hub: Pick<EventHub["Service"], "publish" | "publishTo">,
  notice: SharedNotice,
) =>
  Effect.gen(function* () {
    const state = (yield* orchestration.listWorkspaces).find(
      (candidate) => candidate.workspace.id === notice.workspaceId,
    );
    if (state === undefined) return;
    yield* orchestration.addNote(notice.workspaceId, notice.text, notice.title);
    if (notice.kind === "tidy") return;
    const holder = state.workspace.orchestratorThreadId;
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
    yield* folders.notices.pipe(
      Stream.runForEach((notice) =>
        tellSharedNotice(orchestration, hub, notice).pipe(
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
