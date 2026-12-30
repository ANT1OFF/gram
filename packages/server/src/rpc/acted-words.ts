import { ThreadId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { threadsMentioned, workspacesMentioned } from "../embedding/readable-by.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { ofPerson } from "../persistence/words-sources.ts";
import type { Terminals } from "../terminal/terminals.ts";

/**
 * A member's calls that bring none of their words to a thread they name: what they read of it, how
 * it is listed for them, and a fork, which leaves it as it is. Every other call a viewer may not
 * make counts, so an RPC added later does until it is named here.
 */
export const WORDLESS_RPCS: ReadonlySet<string> = new Set([
  "agentRuntime.installState",
  "agentRuntime.list",
  "agentRuntime.watchInstall",
  "agentRuntime.watchUpdate",
  "agents.support",
  "app.diagnostics",
  "app.handshake",
  "app.keptHost",
  "app.launchChecks",
  "app.usageOverview",
  "attachment.upload",
  "browserView.subscribe",
  "companion.describeSkin",
  "composer.drafts",
  "connectors.catalogue",
  "connectors.configured",
  "connectors.list",
  "docs.opened",
  "dream.automaticStatus",
  "dream.preview",
  "fs.browse",
  "fs.files",
  "fs.list",
  "fs.preview",
  "fs.resolve",
  "fs.tree",
  "fs.vocabulary",
  "git.baseStatus",
  "git.branches",
  "git.prCheckDiagnostic",
  "git.prChecks",
  "git.prDetail",
  "git.refresh",
  "git.upstreamStatus",
  "git.verifyEvidence",
  "git.verifyState",
  "helper.presence",
  "helper.recordEvent",
  "helper.status",
  "hostedCompanion.targets",
  "hostedCompanion.watch",
  "issues.assigned",
  "models.list",
  "models.suggestions",
  "openPrs.list",
  "orchestrator.featureSummary",
  "orchestrator.workerPacking",
  "pages.list",
  "pages.open",
  "palette.filters",
  "pr.hide",
  "pr.labels.list",
  "pr.mergeOptions",
  "pr.reviewerSuggestions",
  "pr.showHidden",
  "pr.status",
  "profiles.list",
  "profiles.vaultInfo",
  "projects.cloneSuggestions",
  "projects.origins",
  "projects.repositories",
  "projects.scripts",
  "request.noticeTitle",
  "request.replies",
  "reviewRequests.list",
  "reviewRequests.refresh",
  "sessions.list",
  "sessions.preview",
  "startFrom.issue",
  "startFrom.search",
  "terminal.checkShell",
  "terminal.list",
  "terminal.resize",
  "terminal.subscribe",
  "thread.browserStatus",
  "thread.catchUp",
  "thread.deviceAnswer",
  "thread.deviceWanted",
  "thread.fork",
  "thread.hideDoc",
  "thread.hydrate",
  "thread.joinTargets",
  "thread.label",
  "thread.markUnread",
  "thread.messageStatus",
  "thread.park",
  "thread.pin",
  "thread.promptHistory",
  "thread.recap",
  "thread.snooze",
  "thread.stash.list",
  "thread.suggestions",
  "thread.whyStuck",
  "threads.reorder",
  "threads.usingCheckout",
  "ui.showPanel",
  "windows.report",
  "windows.watch",
  "workspace.taskPreflight",
  "worktree.cleanupPlan",
  "worktree.list",
  "worktree.pendingPermissions",
  "worktree.pendingPermissionsAt",
  "worktree.size",
  "worktree.status",
  "worktree.storage",
]);

/** What `payload` names, a workspace being saved under its id by `workspace.save` too. */
export const actedOn = (action: string, payload: unknown): unknown =>
  action === "workspace.save" && Predicate.hasProperty(payload, "id")
    ? { workspaceId: payload.id }
    : payload;

/** The thread a terminal was opened in, where it was opened in one. */
export type ThreadOfTerminal = (terminalId: string) => Effect.Effect<ThreadId | undefined>;

const TERMINALS_KNOWN = 1_000;

/** Reads a terminal's thread once, since every key typed in it asks. */
export const threadsOfTerminals = (
  terminals: Pick<Terminals, "list"> | undefined,
): ThreadOfTerminal => {
  const known = new Map<string, ThreadId | undefined>();
  return (terminalId) =>
    terminals === undefined || known.has(terminalId)
      ? Effect.succeed(known.get(terminalId))
      : Effect.map(terminals.list(undefined), (open) => {
          const found = open.find((terminal) => terminal.terminalId === terminalId);
          if (found === undefined) return undefined;
          if (known.size >= TERMINALS_KNOWN) known.clear();
          known.set(terminalId, found.threadId);
          return found.threadId;
        });
};

/**
 * Records that `person` changes the workspaces `payload` names. `noteActed` does it before an act;
 * once it is done it is to be done again, for a digest told of the act meanwhile.
 */
export const noteChanged = (
  store: Pick<ThreadStoreShape, "noteWorkspaceAct">,
  person: string | undefined,
  payload: unknown,
): Effect.Effect<void> =>
  Effect.forEach(
    workspacesMentioned(payload),
    (id) => store.noteWorkspaceAct(WorkspaceId.make(id), [ofPerson(person)]),
    { discard: true },
  );

/**
 * Records that `person` acts in the threads `payload` names, in the thread whose terminal it names
 * (`threadOfTerminal`), and in the orchestrators of the workspaces it names, before the act takes
 * effect: whatever words it brings are theirs.
 */
export const noteActed = (
  store: Pick<ThreadStoreShape, "addThreadWords" | "getWorkspace" | "noteWorkspaceAct">,
  person: string | undefined,
  payload: unknown,
  threadOfTerminal: ThreadOfTerminal = () => Effect.succeed(undefined),
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const threads = new Set(threadsMentioned(payload).map((id) => ThreadId.make(id)));
    if (Predicate.hasProperty(payload, "terminalId") && typeof payload.terminalId === "string") {
      const threadId = yield* threadOfTerminal(payload.terminalId);
      if (threadId !== undefined) threads.add(threadId);
    }
    yield* noteChanged(store, person, payload);
    for (const id of workspacesMentioned(payload)) {
      const state = yield* store.getWorkspace(WorkspaceId.make(id)).pipe(Effect.option);
      const holder = state._tag === "Some" ? state.value.workspace.orchestratorThreadId : undefined;
      if (holder !== undefined) threads.add(holder);
    }
    for (const id of threads) yield* store.addThreadWords(id, { people: [person] });
  });
