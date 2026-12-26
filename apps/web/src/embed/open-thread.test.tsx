// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render } from "@testing-library/react";
import { expect, test } from "vitest";

import { hearOpenThread } from "./open-thread";

const routerAt = (path: string) => {
  const root = createRootRoute();
  const page = (at: string) => createRoute({ getParentRoute: () => root, path: at });
  return createRouter({
    routeTree: root.addChildren([page("/"), page("/t/$threadId"), page("/pages/$threadId")]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
};

test("hears each thread the window opens, and leaving it, with nothing drawn", async () => {
  const router = routerAt("/t/one");
  const heard: (string | undefined)[] = [];
  const stop = hearOpenThread(router, (threadId) => heard.push(threadId));
  const go = (path: string) => act(() => router.navigate({ to: path }));
  await act(async () => {
    render(<RouterProvider router={router} />);
  });
  await go("/t/one");
  await go("/t/two");
  await go("/pages/two");
  await go("/");
  await go("/t/one");
  expect(heard).toEqual(["one", "two", undefined, "one"]);
  stop();
  await go("/t/two");
  expect(heard).toHaveLength(4);
});
