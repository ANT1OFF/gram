// @vitest-environment happy-dom
import { ThreadId, type Thread, type WorkerJob } from "@gram/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import { createMockApi } from "@/api/mock";
import { profileRunDone } from "@/sidebar/status";
import { useThreadsStore } from "@/stores/threads";
import { JobsPanel } from "./jobs-panel";
import { WorktreeHookNotice } from "./worktree-hook-notice";

const threadId = ThreadId.make("t-1");
const job: WorkerJob = {
  id: "j-1",
  label: "tests",
  host: "w-1",
  startedAt: 1,
  endedAt: 2,
  state: "exited",
  code: 0,
  tail: "31 passed",
};
const hook = (log: string) => ({
  checkout: "/repo",
  kind: "setup",
  generation: "g",
  result: { status: "passed", durationMs: 1, log },
});
const thread = (fields: object) =>
  ({ id: threadId, title: "Tests", checkout: { path: "/repo" }, ...fields }) as unknown as Thread;
const light = thread({ jobs: [job], worktreeHooks: [hook("")] });
const whole = thread({
  jobs: [{ ...job, command: "bun run test", tail: "all the output\n31 passed" }],
  worktreeHooks: [hook("the whole log")],
});

const list = () =>
  useThreadsStore.getState().applyEvent({
    type: "threads.snapshot",
    threads: [{ thread: light, status: "cold", pendingRequests: [], queue: [], light: true }],
  });
const shown = (api: ReturnType<typeof createMockApi>) => {
  list();
  render(
    <ApiProvider api={api}>
      <JobsPanel threadId={threadId} />
      <WorktreeHookNotice thread={light} />
    </ApiProvider>,
  );
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useThreadsStore.setState({ byId: {} });
});

it("says the output is on its way, never that a job's last line is all of it, then shows it", async () => {
  const api = createMockApi();
  const answer = Promise.withResolvers<Thread>();
  vi.spyOn(api, "wholeThread").mockReturnValue(answer.promise);
  shown(api);
  expect(screen.getByText("Loading the output…")).toBeTruthy();
  expect(screen.getByText("Loading the log…")).toBeTruthy();
  expect(screen.queryByText("31 passed")).toBeNull();
  answer.resolve(whole);
  expect((await screen.findByLabelText("Job output")).textContent).toContain("all the output");
  expect(screen.queryByText("Loading the output…")).toBeNull();
  expect(useThreadsStore.getState().byId[threadId]).not.toHaveProperty("light");
});

it("asks again when it couldn't be fetched, and after a list that came light again", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const api = createMockApi();
  const ask = vi
    .spyOn(api, "wholeThread")
    .mockRejectedValueOnce(new Error("dropped"))
    .mockRejectedValueOnce(new Error("dropped"))
    .mockResolvedValue(whole);
  shown(api);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(useThreadsStore.getState().byId[threadId]?.thread).toEqual(whole);
  const asked = ask.mock.calls.length;
  list();
  await vi.advanceTimersByTimeAsync(100);
  expect(ask.mock.calls.length).toBeGreaterThan(asked);
  expect(useThreadsStore.getState().byId[threadId]?.thread).toEqual(whole);
});

it("asks again when the answer is older than the list it came after", async () => {
  vi.useFakeTimers();
  const api = createMockApi();
  const newer = { ...whole, revision: 7 };
  const ask = vi
    .spyOn(api, "wholeThread")
    .mockResolvedValue(newer)
    .mockResolvedValueOnce({ ...whole, revision: 3 })
    .mockResolvedValueOnce({ ...whole, revision: 3 });
  useThreadsStore.getState().applyEvent({
    type: "threads.snapshot",
    threads: [
      {
        thread: { ...light, revision: 5 },
        status: "cold",
        pendingRequests: [],
        queue: [],
        light: true,
      },
    ],
  });
  render(
    <ApiProvider api={api}>
      <JobsPanel threadId={threadId} />
      <WorktreeHookNotice thread={light} />
    </ApiProvider>,
  );
  await vi.advanceTimersByTimeAsync(100);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Loading the output…")).toBeTruthy();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(useThreadsStore.getState().byId[threadId]?.thread).toEqual(newer);
});

it("recognizes a profile run before opening it and restores its charter on open", async () => {
  const api = createMockApi();
  const profile = { charter: "Review the work. ".repeat(500), models: ["allowed"] };
  const full = thread({ profile, agentSessionId: "session" });
  const partial = { ...full, profile: { ...profile, charter: "" } };
  const ask = vi.spyOn(api, "wholeThread").mockResolvedValue(full);
  useThreadsStore.getState().applyEvent({
    type: "threads.snapshot",
    threads: [{ thread: partial, status: "cold", pendingRequests: [], queue: [], light: true }],
  });
  const listed = useThreadsStore.getState().byId[threadId]!.thread;
  expect(profileRunDone(listed)).toBe(true);
  expect(listed.profile?.models).toEqual(["allowed"]);
  expect(ask).not.toHaveBeenCalled();
  render(
    <ApiProvider api={api}>
      <WorktreeHookNotice thread={listed} />
    </ApiProvider>,
  );
  await vi.waitFor(() => expect(useThreadsStore.getState().byId[threadId]?.thread).toEqual(full));
  expect(ask).toHaveBeenCalledWith(threadId);
});
