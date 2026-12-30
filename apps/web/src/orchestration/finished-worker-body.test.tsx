// @vitest-environment happy-dom
import { type FinishedWorkerDetail, ThreadId, type Thread } from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ApiProvider } from "@/api/context";
import { createMockApi } from "@/api/mock";
import { useThreadsStore } from "@/stores/threads";
import { FinishedWorkerBody } from "./finished-worker-body";

const threadId = ThreadId.make("t-1");
const thread = { id: threadId, title: "Tests" } as unknown as Thread;
const detail = {
  worker: {
    threadId,
    title: "Tests",
    feature: "login",
    workspaceId: "w-1",
    kept: "archived",
    prs: [],
    closedAt: 1,
  },
  reports: [],
  files: [],
  messages: [],
  earlierOmitted: 0,
} as unknown as FinishedWorkerDetail;

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
});

it("fetches what the list of threads left out of a finished worker's jobs", async () => {
  const api = createMockApi();
  const whole = { ...thread, jobs: [] };
  vi.spyOn(api, "wholeThread").mockResolvedValue(whole);
  useThreadsStore.getState().applyEvent({
    type: "threads.snapshot",
    threads: [{ thread, status: "cold", pendingRequests: [], queue: [], light: true }],
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={new QueryClient()}>
          <ApiProvider api={api}>
            <FinishedWorkerBody detail={detail} />
          </ApiProvider>
        </QueryClientProvider>
      ),
    }),
  });
  render(<RouterProvider router={router} />);
  await vi.waitFor(() =>
    expect(useThreadsStore.getState().byId[threadId]).toMatchObject({ thread: whole }),
  );
  expect(useThreadsStore.getState().byId[threadId]).not.toHaveProperty("light");
});
