// @vitest-environment happy-dom
import { ThreadId, type WorkerJob } from "@gram/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useThreadsStore } from "@/stores/threads";
import { LockWaits, WorkerJobs, jobText } from "./worker-jobs";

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
  const { container, rerender } = render(<WorkerJobs jobs={[job, later]} />);
  const summary = container.querySelector("summary")!;
  expect(summary.textContent).toContain("nextest running on cachyos");
  expect(summary.textContent).toContain("31 passed");
  expect(summary.textContent).toContain("2 jobs");
  const details = screen.getByTestId<HTMLDetailsElement>("worker-jobs");
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect(await screen.findByText("<button>output</button>")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<WorkerJobs jobs={[{ ...job, state: "lost", endedAt: 90000 }, later]} />);
  expect(summary.textContent).toContain("nextest lost on cachyos");
});
