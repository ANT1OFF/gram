import type {
  OrchestratorLedger,
  ProjectId,
  Thread,
  ThreadId,
  ThreadStatus,
  ThreadSummary,
  WorkerLedgerEntry,
  WorkerState,
} from "@gram/contracts";
import { describe, expect, it } from "vitest";

import type { RailTone } from "./rail-model";
import {
  ledgerWorkersOver,
  workersByTab,
  type WorkerRow,
  type WorkersByTab,
} from "./workers-model";
import {
  filteredGroups,
  filterLabel,
  elsewhereLine,
  groupOf,
  lineOf,
  panelRow,
  placementWords,
  STATUS_GROUPS,
  groupedAtOnce,
  rowGroups,
  statusGroups,
  type StatusGroupId,
} from "./workers-panel-model";

// Wednesday 15 October 2026, 14:40 local time.
const NOW = new Date(2026, 9, 15, 14, 40).getTime();
const MINUTE = 60_000;

const worker = (
  id: string,
  state: WorkerState,
  extra: Partial<WorkerLedgerEntry> = {},
): WorkerLedgerEntry => ({
  feature: "refunds",
  projectId: "p-api" as ProjectId,
  project: "api",
  threadId: id as ThreadId,
  title: `Title of ${id}`,
  state,
  status: "idle",
  pendingRequests: [],
  changedFiles: 0,
  overlapsWith: [],
  userIntervened: false,
  messagesFromOrchestrator: 0,
  ...extra,
});

const summary = (id: string, status: ThreadStatus, thread: Partial<Thread> = {}): ThreadSummary =>
  ({
    thread: { id: id as ThreadId, title: `Title of ${id}`, lastActivityAt: NOW, ...thread },
    status,
    pendingRequests: [],
  }) as unknown as ThreadSummary;

const ledgerOf = (workers: WorkerLedgerEntry[]): Pick<OrchestratorLedger, "features"> =>
  ({ features: [{ feature: "refunds", workers }] }) as unknown as Pick<
    OrchestratorLedger,
    "features"
  >;

/** A ⌘J row with just what the panel reads. */
const row = (id: string, tone: RailTone, extra: Partial<WorkerRow> = {}): WorkerRow =>
  ({
    threadId: id as ThreadId,
    title: `Title of ${id}`,
    feature: "refunds",
    repo: "api",
    tab: "now",
    glyph: "idle",
    tone,
    now: "",
    held: false,
    ...extra,
  }) as unknown as WorkerRow;

const tabsOf = (now: WorkerRow[], done: WorkerRow[] = []): WorkersByTab => ({
  now: now.length === 0 ? [] : [{ feature: "refunds", rows: now }],
  done: done.length === 0 ? [] : [{ feature: "refunds", rows: done }],
});

const NONE: ReadonlySet<ThreadId> = new Set();
const needing = (...threads: string[]): ReadonlySet<ThreadId> =>
  new Set(threads.map((id) => id as ThreadId));

const ids = (groups: ReturnType<typeof statusGroups>, id: StatusGroupId) =>
  groups.find((group) => group.id === id)!.rows.map((each) => each.threadId);

describe("the Work list's groups", () => {
  it("lists every group in order, each saying what the work in it wants next", () => {
    const groups = statusGroups(tabsOf([]), {}, NOW, NONE);
    expect(groups.map((group) => group.label)).toEqual([
      "Needs you",
      "To review",
      "Ready to ship",
      "Working",
      "Stopped",
      "Done",
    ]);
    for (const group of groups) expect(group.rows).toEqual([]);
  });

  it("puts a worker under Needs you exactly when the needs-you list has an item on it", () => {
    const listed = needing("a", "b", "w", "h");
    expect(groupOf(row("a", "needs"), listed)).toBe("needs");
    expect(groupOf(row("b", "error"), listed)).toBe("needs");
    // A Waiting on you item on a worker at work: the Inbox lists it, so Needs you does too.
    expect(groupOf(row("w", "working"), listed)).toBe("needs");
    // Finished, with something still on it for you: it needs you before it is done.
    expect(groupOf(row("h", "idle", { tab: "done", glyph: "merged" }), listed)).toBe("needs");
  });

  it("puts every other worker in its tone's group", () => {
    expect(groupOf(row("c", "working"), NONE)).toBe("working");
    expect(groupOf(row("d", "waiting"), NONE)).toBe("working");
    expect(groupOf(row("e", "attention"), NONE)).toBe("stopped");
    expect(groupOf(row("f", "idle"), NONE)).toBe("stopped");
    // Merged with something still pending (its row's tab is Now): it goes on.
    expect(groupOf(row("g", "merged"), NONE)).toBe("working");
    expect(groupOf(row("h", "idle", { tab: "done", glyph: "merged" }), NONE)).toBe("done");
    // An ask put away for Later, a failure dismissed: no item, so not counted as needing you here
    // when the badge and the Inbox don't count it; at rest, its dot still says why.
    expect(groupOf(row("a", "needs"), NONE)).toBe("stopped");
    expect(groupOf(row("b", "error"), NONE)).toBe("stopped");
  });

  it("puts work a person can look at by where its pull request stands, unless it is at it again", () => {
    const stages = new Map([
      ["a" as ThreadId, "review" as const],
      ["b" as ThreadId, "ship" as const],
    ]);
    expect(groupOf(row("a", "waiting"), NONE, stages)).toBe("review");
    expect(groupOf(row("a", "idle"), NONE, stages)).toBe("review");
    expect(groupOf(row("b", "idle"), NONE, stages)).toBe("ship");
    expect(groupOf(row("a", "working"), NONE, stages)).toBe("working");
    expect(groupOf(row("b", "idle"), needing("b"), stages)).toBe("needs");
    expect(groupOf(row("b", "merged", { tab: "done", glyph: "merged" }), NONE, stages)).toBe(
      "done",
    );
  });

  it("reads tones from the shared selector, so its counts are the sidebar's and the Work list's", () => {
    const ledger = ledgerOf([
      worker("ask", "needsUser", { status: "needsInput" }),
      worker("run", "working", { status: "running" }),
      worker("rest", "working"),
      worker("broke", "error"),
      worker("shipped", "merged"),
    ]);
    const byId = {
      ask: summary("ask", "needsInput"),
      run: summary("run", "running"),
      rest: summary("rest", "idle"),
      broke: summary("broke", "error"),
      shipped: summary("shipped", "idle", { completedAt: NOW - 5 * MINUTE }),
    };
    const tabs = workersByTab(ledger, { byId, statusDetail: {}, now: NOW });
    // What the needs-you list holds for this workspace: the ask and the failure.
    const listed = needing("ask", "broke");
    const groups = statusGroups(tabs, byId, NOW, listed);
    // Each row's group is its ⌘J row's, whatever list it is drawn in.
    for (const each of tabs.now.flatMap((feature) => feature.rows)) {
      expect(ids(groups, groupOf(each, listed))).toContain(each.threadId);
    }
    expect(ids(groups, "needs")).toEqual(["ask", "broke"]);
    expect(ids(groups, "working")).toEqual(["run"]);
    expect(ids(groups, "done")).toEqual(["shipped"]);
    expect(groups.reduce((sum, group) => sum + group.rows.length, 0)).toBe(5);
  });

  it("keeps a merged worker with a wake or a monitored run in Working, and one with nothing in Done", () => {
    const at = NOW + 3 * 24 * 60 * MINUTE;
    const ledger = ledgerOf([
      worker("timed", "merged", { wakes: [{ id: "w1", at, note: "look again" }] }),
      worker("watching", "merged", {
        runWatches: [{ repo: "acme/api", runId: 42, since: NOW - MINUTE }],
      }),
      worker("finished", "merged"),
    ]);
    const byId = {
      timed: summary("timed", "idle", { completedAt: NOW - 5 * MINUTE }),
      watching: summary("watching", "idle", { completedAt: NOW - 5 * MINUTE }),
      finished: summary("finished", "idle", { completedAt: NOW - 5 * MINUTE }),
    };
    const tabs = workersByTab(ledger, { byId, statusDetail: {}, now: NOW });
    const groups = statusGroups(tabs, byId, NOW, NONE);
    expect(ids(groups, "working")).toEqual(["timed", "watching"]);
    expect(ids(groups, "done")).toEqual(["finished"]);
    // The sidebar's live count is every worker not over: Working has exactly those.
    const over = ledgerWorkersOver(ledger, byId);
    expect([...over].filter(([, done]) => !done).map(([id]) => id)).toEqual(["timed", "watching"]);
    // Its row says what it waits for and when, as the sidebar's does.
    const timed = groups.find((group) => group.id === "working")!.rows[0]!;
    expect(timed.source.waiting?.kind).toBe("timer");
    expect(timed.line).toContain("18 Oct 14:40");
  });

  it("keeps a resting worker in the group it was placed in, and one not placed yet by its tone", () => {
    const tabs = tabsOf([row("a", "idle"), row("b", "idle")]);
    const placed = new Map([["a" as ThreadId, "working" as const]]);
    const groups = statusGroups(tabs, {}, NOW, NONE, "", placed);
    expect(ids(groups, "working")).toEqual(["a"]);
    expect(ids(groups, "stopped")).toEqual(["b"]);
    // Its dot is its own all the while.
    expect(groups.find((group) => group.id === "working")!.rows[0]!.dot).toBe("idle");
    expect(rowGroups(tabs, needing("b"))).toEqual(
      new Map([
        ["a", "stopped"],
        ["b", "needs"],
      ]),
    );
  });

  it("moves a row at once in and out of Needs you and Done, and never for a rest", () => {
    expect(groupedAtOnce("working", "needs")).toBe(true);
    expect(groupedAtOnce("needs", "working")).toBe(true);
    expect(groupedAtOnce("working", "done")).toBe(true);
    expect(groupedAtOnce("done", "working")).toBe(true);
    expect(groupedAtOnce("working", "stopped")).toBe(false);
    expect(groupedAtOnce("stopped", "working")).toBe(false);
    expect(groupedAtOnce("working", "review")).toBe(false);
    expect(groupedAtOnce("review", "ship")).toBe(true);
  });

  it("filters by search over the title, feature and repo", () => {
    const tabs = tabsOf([row("a", "working"), row("b", "idle", { title: "Fix the mailer" })]);
    const groups = statusGroups(tabs, {}, NOW, NONE, "mailer");
    expect(ids(groups, "working")).toEqual([]);
    expect(ids(groups, "stopped")).toEqual(["b"]);
  });
});

describe("what needs you elsewhere", () => {
  it("says the rest of the pill's count apart from this workspace's", () => {
    expect(elsewhereLine(2, 0)).toBe("2 need you elsewhere");
    expect(elsewhereLine(1, 0)).toBe("1 needs you elsewhere");
    expect(elsewhereLine(1, 2)).toBe("1 more needs you elsewhere");
  });
});

describe("a row", () => {
  it("says its dot, its state in words and its age", () => {
    const at = NOW - 5 * MINUTE;
    const live = panelRow(
      row("a", "waiting", {
        now: "Waiting · checks",
        waiting: { label: "Waiting · checks" } as WorkerRow["waiting"],
      }),
      summary("a", "idle", { lastActivityAt: at }),
      NOW,
    );
    expect(live.dot).toBe("waiting");
    expect(live.status).toBe("Waiting · checks");
    expect(live.age).toBe("5m");
    expect(live.at).toBe("14:35");
    expect(live.mainOnly).toBe(false);
  });

  it("is now while it has just moved, and finished work goes by when it finished", () => {
    expect(panelRow(row("a", "working"), summary("a", "running"), NOW).age).toBe("now");
    const done = panelRow(
      row("b", "merged", { tab: "done", glyph: "merged", finishedAt: NOW - 3 * 60 * MINUTE }),
      summary("b", "idle", { lastActivityAt: NOW }),
      NOW,
    );
    expect(done.dot).toBe("merged");
    expect(done.age).toBe("3h");
  });

  it("names the joined machine its checkout is on, and none for this one", () => {
    const remote = summary("a", "running", {
      checkout: {
        kind: "worktree",
        path: "/srv/w",
        branch: "b",
        repoRoot: "/srv/r",
        hostId: "m-0123456789abcdef01234567",
      },
    } as Partial<Thread>);
    expect(panelRow(row("a", "working"), remote, NOW).hostId).toBe("m-0123456789abcdef01234567");
    expect(panelRow(row("a", "working"), summary("a", "running"), NOW).hostId).toBeUndefined();
  });

  it("carries where its orchestrator put it, in the provider's short words", () => {
    const placement = {
      machine: "w-ab12",
      picks: { isolation: "vm", architecture: "amd64", size: "large" },
      why: "Its tests start Docker.",
    };
    const placed = summary("a", "running", {
      spawnedBy: { threadId: "t-0" as ThreadId, feature: "x", placement },
    });
    expect(panelRow(row("a", "working"), placed, NOW).placement).toEqual(placement);
    const choices = [
      {
        id: "isolation",
        label: "Kind",
        default: "container",
        options: [{ id: "vm", label: "Virtual machine", short: "VM", available: true }],
      },
      {
        id: "size",
        label: "Size",
        default: "small",
        options: [{ id: "large", label: "Large", short: "L", available: true }],
      },
    ];
    expect(placementWords(placement, choices)).toBe("Own · VM · amd64 · L");
    expect(placementWords(placement)).toBe("Own · vm · amd64 · large");
    expect(placementWords({ machine: "w-ab12", shared: true })).toBe("Shared");
  });

  it("adds its now line to the state's word", () => {
    expect(panelRow(row("a", "working", { now: "running tests" }), undefined, NOW).status).toBe(
      "Running · running tests",
    );
    expect(panelRow(row("a", "idle"), undefined, NOW)).toMatchObject({
      status: "Stopped",
      age: "",
    });
  });

  it("says Starting while it is spawned and not begun, never Stopped", () => {
    const starting = row("a", "working", { starting: true, now: "starting…" });
    expect(panelRow(starting, undefined, NOW).status).toBe("Starting…");
  });

  it("opens in the main view only once closed with its worktree, or for a solo thread", () => {
    expect(panelRow(row("a", "merged", { cleanedUp: true }), undefined, NOW).mainOnly).toBe(true);
    expect(panelRow(row("b", "merged", { solo: true }), undefined, NOW).mainOnly).toBe(true);
  });
});

describe("the filter", () => {
  const groups = statusGroups(tabsOf([]), {}, NOW, NONE);

  it("shows every group with none picked", () => {
    expect(filteredGroups(groups, new Set())).toHaveLength(STATUS_GROUPS.length);
    expect(filterLabel(new Set())).toBe("All work");
  });

  it("shows only the groups picked, and names them", () => {
    const shown = new Set<StatusGroupId>(["needs", "review"]);
    expect(filteredGroups(groups, shown).map((group) => group.id)).toEqual(["needs", "review"]);
    expect(filterLabel(shown)).toBe("Needs you, To review");
  });
});

describe("a row's status line", () => {
  it("leaves out the state word its group's heading says, and keeps one that heading doesn't", () => {
    expect(lineOf("Waiting · checks on #88", "waiting")).toBe("Checks on #88");
    expect(lineOf("Needs you · wants to push", "needs")).toBe("Wants to push");
    expect(lineOf("Paused · limit until 08:10", "waiting")).toBe("Paused · limit until 08:10");
    expect(lineOf("Running", "working")).toBe("Running");
  });
});
