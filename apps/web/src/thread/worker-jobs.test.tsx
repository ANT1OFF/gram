// @vitest-environment happy-dom
import { ThreadId, type WorkerJob } from "@gram/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useThreadsStore } from "@/stores/threads";
import { jobsByMessage } from "./job-card";
import { WorkerJobs } from "./jobs-panel";
import { LockWaits, jobText } from "./worker-jobs";

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

it.each(["w", undefined])(
  "names only predecessors in a known shared workspace (%s)",
  (workspaceId) => {
    useThreadsStore.setState({
      byId: {
        a: {
          thread: {
            workspaceId,
            lockWaits: [
              { name: "build", behind: "b" },
              { name: "test", behind: "c" },
              { name: "lint", behind: "missing" },
            ],
          },
        },
        b: { thread: { workspaceId, title: "Compile API" } },
        c: { thread: { workspaceId: "other", title: "Foreign worker" } },
      } as never,
    });
    render(<LockWaits threadId={ThreadId.make("a")} />);
    const lines = screen.getByTestId("worker-locks").children;
    expect(Array.from(lines, (line) => line.textContent)).toEqual([
      "build queued behind " + (workspaceId ? "Compile API" : "another worker"),
      "test queued behind another worker",
      "lint queued behind another worker",
    ]);
  },
);

const job: WorkerJob = {
  id: "test",
  label: "nextest",
  host: "cachyos",
  state: "running",
  startedAt: 0,
  expectedMinutes: 40,
  tail: "start\n31 passed",
};
const message = (createdAt: number) => ({
  id: String(createdAt),
  role: "assistant" as const,
  parts: [],
  metadata: { createdAt },
});

it("keeps a job at its launch point as earlier and later messages arrive", () => {
  const started = { ...job, startedAt: 20 };
  expect(jobsByMessage([message(30)], [started])?.get(-1)).toEqual([started]);
  expect(jobsByMessage([message(10), message(30), message(40)], [started])?.get(0)).toEqual([
    started,
  ]);
});

it("freezes the elapsed time at the recorded end even without an exit code", () => {
  expect(jobText({ ...job, state: "lost", endedAt: 22000 }, 9999999)).toBe(
    "nextest lost on cachyos · 22 s of ~40 min",
  );
  expect(
    jobText({ ...job, state: "exited", signal: "SIGTERM", endedAt: 60_000 }, 9999999),
  ).toContain("exited (SIGTERM) on cachyos · 1 of ~40 min");
});
it("keeps a running job visible over a newer result and shows every tail as plain text on expansion", async () => {
  const later: WorkerJob = {
    ...job,
    id: "second",
    label: "build",
    state: "exited",
    code: 0,
    endedAt: 60000,
    tail: "<button>output</button>",
  };
  const { container, rerender } = render(<WorkerJobs request={null} jobs={[job, later]} />);
  const [laterSummary, summary] = container.querySelectorAll("summary");
  expect(summary!.parentElement!.hasAttribute("open")).toBe(true);
  expect(summary!.textContent).toContain("nextest");
  expect(screen.getByTestId("worker-jobs").textContent).toContain("cachyos");
  expect(screen.getByTestId("worker-jobs").textContent).toContain("31 passed");
  expect(container.querySelectorAll("details")).toHaveLength(2);
  fireEvent.click(laterSummary!);
  expect(await screen.findByText("<button>output</button>")).toBeTruthy();
  expect(container.querySelector("pre button")).toBeNull();
  rerender(<WorkerJobs request={null} jobs={[{ ...job, state: "lost", endedAt: 90000 }, later]} />);
  expect(summary!.textContent).toContain("Lost");
  expect(laterSummary!.parentElement!.hasAttribute("open")).toBe(true);
});
