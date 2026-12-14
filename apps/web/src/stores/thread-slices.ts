import {
  ThreadId,
  type CompactionActivity,
  type GitState,
  type ProjectId,
  type Thread,
  type ThreadStatus,
  type ThreadSummary,
  type WorkspaceId,
} from "@gram/contracts";

/**
 * Stable identity, naming, organization and workspace fields of a thread. Kept apart from volatile
 * runtime ticks (`lastActivityAt`, `revision`, `status`, `statusDetail`, `git`, `usage`) so list
 * rows and selectors reading thread identity never re-render while workers stream.
 */
export interface ThreadMeta {
  readonly id: ThreadId;
  readonly projectId: ProjectId | undefined;
  readonly title: string;
  readonly userNamed: boolean;
  readonly model: Thread["model"] | undefined;
  readonly mode: Thread["mode"] | undefined;
  readonly checkout: Thread["checkout"] | undefined;
  readonly currentCheckout: Thread["currentCheckout"];
  readonly extraCheckouts: Thread["extraCheckouts"];
  readonly labels: Thread["labels"];
  readonly pinned: boolean;
  readonly parked: boolean;
  readonly unread: boolean;
  readonly snoozedUntil: number | undefined;
  readonly completedAt: number | undefined;
  readonly role: Thread["role"];
  readonly workspaceId: WorkspaceId | undefined;
  readonly spawnedBy: Thread["spawnedBy"];
  readonly sortOrder: number | undefined;
  readonly createdAt: number;
  readonly sentTo: Thread["sentTo"];
  readonly boundPr: Thread["boundPr"];
  readonly extraPrs: Thread["extraPrs"];
  readonly hiddenPrs: Thread["hiddenPrs"];
  readonly babysit: Thread["babysit"];
}

/**
 * Volatile per-thread execution state updated by status, activity, queue, request, plan and
 * background events. Kept separate from `ThreadMeta` and `GitState` so unrelated updates do not
 * disturb identity or git subscribers.
 */
export interface ThreadRuntime {
  readonly status: ThreadStatus;
  readonly lastActivityAt: number;
  readonly lastViewedAt: number | undefined;
  readonly activity: string | undefined;
  readonly compaction: CompactionActivity | undefined;
  readonly pendingRequests: ThreadSummary["pendingRequests"];
  readonly queue: ThreadSummary["queue"];
  readonly plan: ThreadSummary["plan"];
  readonly waits: ThreadSummary["waits"];
  readonly helperResolved: ThreadSummary["helperResolved"];
  readonly ports: ThreadSummary["ports"];
  readonly background: ThreadSummary["background"];
  readonly backgroundOutput: ThreadSummary["backgroundOutput"];
  readonly terminalProcesses: ThreadSummary["terminalProcesses"];
  readonly pendingRestart: ThreadSummary["pendingRestart"];
  readonly lapsedConnectors: ThreadSummary["lapsedConnectors"];
  readonly identity: ThreadSummary["identity"];
  readonly capabilities: ThreadSummary["capabilities"];
}

export interface ThreadSlices {
  readonly meta: Readonly<Record<string, ThreadMeta>>;
  readonly runtime: Readonly<Record<string, ThreadRuntime>>;
  readonly git: Readonly<Record<string, GitState>>;
}

const EMPTY_LABELS: Thread["labels"] = [];
const EMPTY_REQUESTS: ThreadSummary["pendingRequests"] = [];
const EMPTY_QUEUE: ThreadSummary["queue"] = [];

const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

const sameStrings = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]));

const sameModel = (a: Thread["model"] | undefined, b: Thread["model"] | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.agent === b.agent &&
    a.model === b.model &&
    a.profileId === b.profileId &&
    a.variant === b.variant &&
    a.speed === b.speed);

/** Projects the stable identity slice from a `Thread` record (defensive against partial test mocks). */
export const metaOf = (thread: Thread | undefined, fallbackId: string): ThreadMeta => ({
  id: thread?.id ?? ThreadId.make(fallbackId || "_"),
  projectId: thread?.projectId,
  title: thread?.title ?? "",
  userNamed: thread?.userNamed ?? false,
  model: thread?.model,
  mode: thread?.mode,
  checkout: thread?.checkout,
  currentCheckout: thread?.currentCheckout,
  extraCheckouts: thread?.extraCheckouts,
  labels: thread?.labels ?? EMPTY_LABELS,
  pinned: thread?.pinned ?? false,
  parked: thread?.parked ?? false,
  unread: thread?.unread ?? false,
  snoozedUntil: thread?.snoozedUntil,
  completedAt: thread?.completedAt,
  role: thread?.role,
  workspaceId: thread?.workspaceId,
  spawnedBy: thread?.spawnedBy,
  sortOrder: thread?.sortOrder,
  createdAt: thread?.createdAt ?? 0,
  sentTo: thread?.sentTo,
  boundPr: thread?.boundPr,
  extraPrs: thread?.extraPrs,
  hiddenPrs: thread?.hiddenPrs,
  babysit: thread?.babysit,
});

/** True when every field on `ThreadMeta` is equal, ignoring volatile `lastActivityAt` / `revision`. */
export const sameThreadMeta = (a: ThreadMeta | undefined, b: ThreadMeta): boolean =>
  a !== undefined &&
  a.id === b.id &&
  a.projectId === b.projectId &&
  a.title === b.title &&
  a.userNamed === b.userNamed &&
  a.mode === b.mode &&
  a.pinned === b.pinned &&
  a.parked === b.parked &&
  a.unread === b.unread &&
  a.snoozedUntil === b.snoozedUntil &&
  a.completedAt === b.completedAt &&
  a.role === b.role &&
  a.workspaceId === b.workspaceId &&
  a.sortOrder === b.sortOrder &&
  a.createdAt === b.createdAt &&
  sameModel(a.model, b.model) &&
  sameValue(a.spawnedBy, b.spawnedBy) &&
  sameStrings(a.labels, b.labels) &&
  sameValue(a.checkout, b.checkout) &&
  sameValue(a.currentCheckout, b.currentCheckout) &&
  sameValue(a.extraCheckouts, b.extraCheckouts) &&
  sameValue(a.sentTo, b.sentTo) &&
  sameValue(a.boundPr, b.boundPr) &&
  sameValue(a.extraPrs, b.extraPrs) &&
  sameValue(a.hiddenPrs, b.hiddenPrs) &&
  sameValue(a.babysit, b.babysit);

/** Projects the volatile runtime slice from a `ThreadSummary` (defensive against partial test mocks). */
export const runtimeOf = (summary: ThreadSummary): ThreadRuntime => ({
  status: summary.status ?? "cold",
  lastActivityAt: summary.thread?.lastActivityAt ?? 0,
  lastViewedAt: summary.thread?.lastViewedAt,
  activity: summary.activity,
  compaction: summary.compaction,
  pendingRequests: summary.pendingRequests ?? EMPTY_REQUESTS,
  queue: summary.queue ?? EMPTY_QUEUE,
  plan: summary.plan,
  waits: summary.waits,
  helperResolved: summary.helperResolved,
  ports: summary.ports,
  background: summary.background,
  backgroundOutput: summary.backgroundOutput,
  terminalProcesses: summary.terminalProcesses,
  pendingRestart: summary.pendingRestart,
  lapsedConnectors: summary.lapsedConnectors,
  identity: summary.identity,
  capabilities: summary.capabilities,
});

const sameRuntime = (a: ThreadRuntime | undefined, b: ThreadRuntime): boolean =>
  a !== undefined &&
  a.status === b.status &&
  a.lastActivityAt === b.lastActivityAt &&
  a.lastViewedAt === b.lastViewedAt &&
  a.activity === b.activity &&
  a.pendingRestart === b.pendingRestart &&
  sameValue(a.compaction, b.compaction) &&
  sameValue(a.pendingRequests, b.pendingRequests) &&
  sameValue(a.queue, b.queue) &&
  sameValue(a.plan, b.plan) &&
  sameValue(a.waits, b.waits) &&
  sameValue(a.helperResolved, b.helperResolved) &&
  sameValue(a.ports, b.ports) &&
  sameValue(a.background, b.background) &&
  sameValue(a.backgroundOutput, b.backgroundOutput) &&
  sameValue(a.terminalProcesses, b.terminalProcesses) &&
  sameValue(a.lapsedConnectors, b.lapsedConnectors) &&
  sameValue(a.identity, b.identity) &&
  sameValue(a.capabilities, b.capabilities);

/** Updates one thread's `ThreadMeta`, preserving the map reference when nothing in `ThreadMeta` changed. */
export const upsertMeta = (meta: ThreadSlices["meta"], thread: Thread): ThreadSlices["meta"] => {
  const next = metaOf(thread, thread.id);
  const current = meta[thread.id];
  return sameThreadMeta(current, next) ? meta : { ...meta, [thread.id]: next };
};

/** Updates one thread's `ThreadRuntime`, preserving the map reference when nothing changed. */
export const patchRuntime = (
  runtime: ThreadSlices["runtime"],
  threadId: string,
  fn: (current: ThreadRuntime) => ThreadRuntime,
): ThreadSlices["runtime"] => {
  const current = runtime[threadId];
  if (current === undefined) return runtime;
  const next = fn(current);
  return next === current ? runtime : { ...runtime, [threadId]: next };
};

/**
 * Reconciles `meta`, `runtime` and `git` against a full `byId` map (snapshot resync or direct
 * `setState({ byId })`), keeping prior slice and per-thread references whenever their fields did
 * not change.
 */
export const reconcileSlicesFromById = (
  previous: ThreadSlices,
  byId: Readonly<Record<string, ThreadSummary>>,
): ThreadSlices => {
  const ids = Object.keys(byId);
  let metaChanged = Object.keys(previous.meta).length !== ids.length;
  let runtimeChanged = Object.keys(previous.runtime).length !== ids.length;
  let gitCount = 0;
  let gitChanged = false;
  const nextMeta: Record<string, ThreadMeta> = {};
  const nextRuntime: Record<string, ThreadRuntime> = {};
  const nextGit: Record<string, GitState> = {};

  for (const id of ids) {
    const summary = byId[id];
    if (summary === undefined) continue;

    const candidateMeta = metaOf(summary.thread, id);
    const prevMeta = previous.meta[id];
    if (sameThreadMeta(prevMeta, candidateMeta)) {
      nextMeta[id] = prevMeta!;
    } else {
      nextMeta[id] = candidateMeta;
      metaChanged = true;
    }

    const candidateRuntime = runtimeOf(summary);
    const prevRuntime = previous.runtime[id];
    if (sameRuntime(prevRuntime, candidateRuntime)) {
      nextRuntime[id] = prevRuntime!;
    } else {
      nextRuntime[id] = candidateRuntime;
      runtimeChanged = true;
    }

    if (summary.git !== undefined) {
      gitCount++;
      const prevGit = previous.git[id];
      if (sameValue(prevGit, summary.git)) {
        nextGit[id] = prevGit!;
      } else {
        nextGit[id] = summary.git;
        gitChanged = true;
      }
    } else if (previous.git[id] !== undefined) {
      gitChanged = true;
    }
  }

  if (Object.keys(previous.git).length !== gitCount) gitChanged = true;

  return {
    meta: metaChanged ? nextMeta : previous.meta,
    runtime: runtimeChanged ? nextRuntime : previous.runtime,
    git: gitChanged ? nextGit : previous.git,
  };
};
