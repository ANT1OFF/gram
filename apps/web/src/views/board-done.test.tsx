// @vitest-environment happy-dom
import type { FeatureCard, FeatureCardWorker, ThreadId, WorkspaceId } from "@gram/contracts";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { railRows, type RailFacts } from "@/orchestration/rail-model";
import { renderWithApi } from "@/panels/test-utils";
import { useThreadsStore } from "@/stores/threads";

import { boardJobs } from "./board-jobs.testing";
import { DoneBand, doneEnded, donePr, doneRows } from "./board-done";

const worker = (id: string, over: Partial<FeatureCardWorker> = {}): FeatureCardWorker => ({
  threadId: id as ThreadId,
  title: id,
  project: "api",
  state: "working",
  station: "working",
  now: "editing code",
  prs: [],
  overlapsWith: [],
  overlapFiles: [],
  ...over,
});

const card = (feature: string, workers: FeatureCardWorker[]): FeatureCard => ({
  workspaceId: "ws-1" as WorkspaceId,
  feature,
  station: "briefed",
  version: 1,
  workers,
  createdAt: 1,
  updatedAt: 1,
});

const facts: RailFacts = {
  asking: new Set(),
  status: () => undefined,
  over: new Map([["g" as ThreadId, false]]),
};

describe("the Board's Done band", () => {
  const shipped = worker("m", {
    state: "merged",
    station: "merged",
    prs: [
      { repo: "o/api", number: 7, state: "closed" },
      { repo: "o/api", number: 9, state: "merged" },
    ],
  });
  const closed = worker("c", { title: "Release notes", state: "done", station: "review" });
  const cards = [
    card("shipped", [shipped]),
    card("closed", [closed]),
    card("going", [worker("g")]),
  ];

  afterEach(() => {
    cleanup();
    useThreadsStore.setState({ byId: {} });
  });

  it("shows a single worker's job but never attributes it to a whole group", () => {
    boardJobs("m", { state: "exited", code: 0, tail: "passed" });
    const rows = doneRows(
      railRows([card("single", [shipped]), card("group", [shipped, closed])], facts, "all"),
    );
    renderWithApi(<DoneBand rows={rows} workspaceId="ws-1" repos={false} onOpen={() => {}} />, {
      orchestratorLedger: () => new Promise<never>(() => {}),
      watchLedger: () => ({
        [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
      }),
    });
    const lines = screen.getAllByTestId("board-done-row");
    const single = within(lines.find((line) => line.dataset["feature"] === "single")!);
    const group = within(lines.find((line) => line.dataset["feature"] === "group")!);
    expect(single.getByTestId("board-job").textContent).toContain("nextest exited (0)");
    expect(single.getByTestId("board-done-report").textContent).toContain("passed");
    expect(group.queryByTestId("board-job")).toBeNull();
  });

  it("lists the lines that have left the Board for Done, as the sidebar's rule has it", () => {
    const rows = railRows(cards, facts, "all");
    expect(doneRows(rows).map((row) => row.feature)).toEqual(["closed", "shipped"]);
  });

  it("names the PR a line ended with: a merged one first, else its first", () => {
    const rows = railRows(cards, facts, "all");
    expect(donePr(rows.find((row) => row.feature === "shipped")!)).toEqual({
      number: 9,
      state: "merged",
    });
    expect(donePr(rows.find((row) => row.feature === "closed")!)).toBeUndefined();
  });
});

describe("doneEnded", () => {
  // Local times, as the row shows them.
  const now = new Date(2026, 5, 15, 12, 0).getTime();

  it("says the clock for a row that ended today", () => {
    expect(doneEnded(new Date(2026, 5, 15, 9, 52).getTime(), now)).toBe("09:52");
  });

  it("says the day alone for another day, so the column's one line holds it", () => {
    expect(doneEnded(new Date(2026, 5, 12, 10, 0).getTime(), now)).toBe("12 Jun");
    expect(doneEnded(new Date(2025, 5, 12, 10, 0).getTime(), now)).toBe("12 Jun 2025");
  });
});
