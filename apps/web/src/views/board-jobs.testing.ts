import type { ProjectId, Thread, ThreadId, WorkerJob } from "@gram/contracts";

import { useThreadsStore } from "@/stores/threads";

/** A worker with job history, as the Board reads it from the thread store. */
export const boardJobs = (id: string, ...entries: Partial<WorkerJob>[]) => {
  const jobs = entries.map((fields, index): WorkerJob => ({
    id: String(index),
    label: "nextest",
    host: "cachyos",
    state: "running",
    startedAt: Date.now(),
    expectedMinutes: 40,
    tail: "first line\nlatest line",
    ...fields,
  }));
  const thread: Thread = {
    id: id as ThreadId,
    projectId: "api" as ProjectId,
    title: id,
    userNamed: false,
    model: { agent: "codex", model: "fake" },
    mode: "default",
    checkout: { kind: "main", path: "/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 0,
    lastActivityAt: 0,
    jobs,
  };
  useThreadsStore.setState({
    byId: { [id]: { thread, status: "idle", pendingRequests: [], queue: [] } },
  });
};
