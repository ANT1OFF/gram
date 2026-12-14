// @vitest-environment happy-dom
import type { FeatureStage, FeatureStation, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api } from "@/api/types";
import type { RailRow, RailTone, RailWorker } from "@/orchestration/rail-model";
import { renderWithApi } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import { boardJobs } from "./board-jobs.testing";
import { GridLine, type LineStage } from "./board-grid";

// A Board line as the grid draws it (moved down from e2e/board-rail.spec.ts): each worker on the
// station its card gives it, with its tone; the needs mark; the plan in the Stage cell in place of
// the station bar; the helper's sentence when there is one; and a worker's click handed to the Board.

/** An api whose ledger for the workspace never comes in, and with no helper's sentence to add. */
const api = {
  orchestratorLedger: () => new Promise<never>(() => {}),
  watchLedger: () => ({
    [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
  }),
  featureSummary: async () => null,
} satisfies Partial<Api>;

/** The same api, with a ledger whose worker `a` last reported at `at`. */
const reported = (at: number) =>
  ({
    ...api,
    orchestratorLedger: async () => ({
      workspaceId: "w",
      features: [
        { feature: "mail", workers: [{ threadId: "a", lastReport: { summary: "On it", at } }] },
      ],
      questions: [],
    }),
  }) as unknown as Partial<Api>;

const worker = (id: string, tone: RailTone): RailWorker =>
  ({
    threadId: id,
    title: `Task ${id}`,
    now: "editing",
    tone,
    prs: [],
    overlaps: [],
  }) as unknown as RailWorker;

const row = (
  feature: string,
  cells: Partial<Record<FeatureStation, RailWorker[]>>,
  needs = false,
  summary?: string,
): RailRow =>
  ({
    feature,
    title: feature,
    settled: false,
    finished: false,
    needs,
    reach: 1,
    projects: ["api"],
    card: {
      workspaceId: "w",
      feature,
      version: 1,
      workers: Object.values(cells)
        .flat()
        .map((each) => ({ threadId: each.threadId })),
      ...(summary === undefined ? {} : { summary: { version: 1, text: summary } }),
    },
    cells: {
      briefed: cells.briefed ?? [],
      working: cells.working ?? [],
      checks: cells.checks ?? [],
      review: cells.review ?? [],
      merged: cells.merged ?? [],
    },
    held: [],
  }) as unknown as RailRow;

const draw = (
  line: RailRow,
  {
    stage,
    onOpen = () => {},
    with: given = api,
    asking = new Set<ThreadId>(),
  }: { stage?: LineStage; onOpen?: () => void; with?: Partial<Api>; asking?: Set<ThreadId> } = {},
) =>
  renderWithApi(
    <GridLine row={line} stage={stage} repos={false} asking={asking} onOpen={onOpen} />,
    given,
  );

const plan = (setAt: number): FeatureStage => ({
  plan: ["Draft", "Published", "Pinned"],
  stage: "Published",
  setBy: "orchestrator",
  setAt,
});

const workers = () =>
  screen
    .getAllByTestId("rail-worker")
    .map((each) => [each.dataset["threadId"], each.dataset["station"], each.dataset["tone"]]);

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

describe("a Board grid line", () => {
  it("does not expose a queue predecessor when workspace membership is unknown", () => {
    boardJobs("a");
    const summary = useThreadsStore.getState().byId["a"]!;
    useThreadsStore.setState({
      byId: {
        a: {
          ...summary,
          thread: { ...summary.thread, lockWaits: [{ name: "build", behind: "b" as ThreadId }] },
        },
        b: {
          ...summary,
          thread: { ...summary.thread, id: "b" as ThreadId, title: "Unrelated worker" },
        },
      },
    });
    draw(row("mail", { working: [worker("a", "waiting")] }));
    expect(screen.getByTestId("board-job").textContent).toBe("build queued behind another worker");
  });

  it.each([
    ["waiting", false, undefined, "running"],
    ["waiting", false, undefined, "exited"],
    ["needs", false, "Needs you", "running"],
    ["error", false, "Failed", "exited"],
    ["waiting", true, "Waiting", "running"],
  ] as const)(
    "shows a lock with %s, asking %s, status %s and a %s job",
    (tone, asking, label, state) => {
      boardJobs("a", { state, code: 7 });
      const summary = useThreadsStore.getState().byId["a"]!;
      useThreadsStore.setState({
        byId: {
          a: {
            ...summary,
            thread: {
              ...summary.thread,
              workspaceId: "w",
              lockWaits: [{ name: "build", behind: "b" }],
            },
          },
          b: { thread: { workspaceId: "w", title: "Compile API" } },
        } as never,
      });
      draw(row("mail", { working: [worker("a", tone)] }), {
        asking: new Set(asking ? ["a" as ThreadId] : []),
      });
      const block = screen.getByTestId("board-job");
      expect(block.firstElementChild?.textContent).toBe("build queued behind Compile API");
      expect(block.lastElementChild?.textContent).toContain("nextest " + state);
      expect(screen.getByTestId("rail-worker-open").contains(block)).toBe(!label);
      expect(screen.queryByTestId("rail-status")?.textContent).toBe(label);
    },
  );

  it("leads with the newest active job and counts the others", () => {
    boardJobs("a", { label: "compile" }, {}, { state: "exited", code: 0 });
    draw(row("mail", { working: [worker("a", "waiting")] }));
    const open = screen.getByTestId("rail-worker-open");
    expect(open.textContent).toContain("nextest running on cachyos");
    expect(open.textContent).toContain("+1 more");
    expect(open.textContent).toContain("latest line");
    expect(screen.queryByTestId("rail-status")).toBeNull();
  });

  it.each([
    ["needs", false, "Needs you"],
    ["error", false, "Failed"],
    ["waiting", true, "Waiting"],
  ] as const)(
    "keeps %s status and report beside a job when asking is %s",
    async (tone, asking, label) => {
      boardJobs("a", {});
      draw(row("mail", { working: [worker("a", tone)] }), {
        with: reported(2000),
        asking: new Set(asking ? ["a" as ThreadId] : []),
      });
      expect((await screen.findByTestId("grid-report")).textContent).toContain("On it");
      expect(screen.getByTestId("rail-status").textContent).toBe(label);
      expect(screen.getByTestId("board-job").textContent).toContain("nextest running");
    },
  );

  it("puts an exit below the worker status", () => {
    boardJobs("a", { state: "exited", code: 7, startedAt: 0, endedAt: 60000 });
    draw(row("mail", { working: [worker("a", "working")] }));
    expect(screen.getByTestId("rail-status").textContent).toBe("Running");
    expect(screen.getByTestId("board-job").textContent).toContain(
      "exited (7) on cachyos · 1 of ~40 min",
    );
    expect(screen.getByTestId("rail-worker-open").textContent).not.toContain("exited");
  });

  it("puts each worker on its card's station, in the stations' order, with its tone", () => {
    draw(
      row("mail", {
        review: [worker("c", "waiting")],
        working: [worker("a", "working"), worker("b", "needs")],
      }),
    );
    expect(workers()).toEqual([
      ["a", "working", "working"],
      ["b", "working", "needs"],
      ["c", "review", "waiting"],
    ]);
    // Several workers: the feature heads their rows, and says how many need you.
    expect(screen.getByTestId("grid-workers").textContent).toMatch(/^3 workers · 1 needs you$/);
  });

  it("is one row for one worker", () => {
    draw(row("docs", { checks: [worker("d", "working")] }));
    expect(workers()).toEqual([["d", "checks", "working"]]);
    expect(screen.queryByTestId("grid-workers")).toBeNull();
  });

  it("marks a line that needs you", () => {
    draw(row("docs", { working: [worker("d", "needs")] }, true));
    expect(screen.getByTestId("rail-needs")).toBeTruthy();
  });

  it("says where it stands once: its plan in the Stage cell, else the station bar", () => {
    const cells = { review: [worker("a", "working")] };
    const { unmount } = draw(row("mail", cells));
    expect(screen.getByTestId("grid-stage")).toBeTruthy();
    expect(screen.queryByTestId("rail-plan")).toBeNull();
    unmount();
    draw(row("mail", cells), { stage: { stage: plan(Date.now()), target: { group: "release" } } });
    expect(screen.queryByTestId("grid-stage")).toBeNull();
    expect(screen.getByTestId("rail-plan").dataset["of"]).toBe("group");
    expect(screen.getByTestId("rail-plan-name").textContent).toBe("Published · 2 of 3");
  });

  it("greys a stage set before the line's latest report, and says when it was set", async () => {
    const cells = { review: [worker("a", "working")] };
    const { unmount } = draw(row("mail", cells), {
      stage: { stage: plan(1_000), target: { feature: "mail" } },
      with: reported(2_000),
    });
    await waitFor(() => expect(screen.getByTestId("rail-plan").dataset["behind"]).toBe("true"));
    expect(screen.getByTestId("rail-plan-set").textContent).toMatch(/^set /);
    unmount();
    draw(row("mail", cells), {
      stage: { stage: plan(3_000), target: { feature: "mail" } },
      with: reported(2_000),
    });
    // The report has come in, and the stage is newer than it.
    await screen.findByTestId("grid-report");
    expect(screen.getByTestId("rail-plan").dataset["behind"]).toBeUndefined();
    expect(screen.queryByTestId("rail-plan-set")).toBeNull();
  });

  it("carries the helper's sentence when it has one, and is complete without", () => {
    const cells = { working: [worker("a", "working")] };
    const { unmount } = draw(row("mail", cells));
    expect(screen.queryByTestId("rail-summary")).toBeNull();
    unmount();
    const summary = "Endpoint in review; three branches ready to push.";
    draw(row("mail", cells, false, summary));
    expect(screen.getByTestId("rail-summary").textContent).toBe(summary);
  });

  it("hands a worker's click to the Board with its thread", () => {
    const onOpen = vi.fn();
    draw(row("mail", { working: [worker("a", "working")] }), { onOpen });
    fireEvent.click(screen.getByTestId("rail-worker-open"));
    expect(onOpen).toHaveBeenCalledWith("a", expect.anything());
  });
});
