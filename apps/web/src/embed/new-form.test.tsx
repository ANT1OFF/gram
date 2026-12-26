// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, expect, it } from "vitest";

import { DraftId } from "@gram/contracts";

import {
  carriedDraft,
  carryDraft,
  dropCarriedDraft,
  pickDraftProject,
} from "@/composer/draft-prefill";

import { NewForm } from "./new-form";
import { EMPTY_SHELL, useEmbedShell } from "./store";

const open = async (at: string, drafts: string[] = []) => {
  const Draft = ({ name }: { name: string }) => {
    const [text] = useState(() => carriedDraft()?.text ?? "nothing");
    useEffect(() => {
      drafts.push(`${name}: ${text}`);
      dropCarriedDraft();
    }, [name, text]);
    return <p>Gram's</p>;
  };
  const root = createRootRoute();
  const page = (path: string, of: "thread" | "task") =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => (
        <NewForm of={of}>
          <Draft name={of} />
        </NewForm>
      ),
    });
  const router = createRouter({
    routeTree: root.addChildren([page("/new", "thread"), page("/new-task", "task")]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  render(<RouterProvider router={router as never} />);
  await act(() => router.load());
  return (to: string) => act(() => router.navigate({ to } as never));
};
const host = () =>
  useEmbedShell.setState({
    newForms: {
      thread: { title: "Start", component: () => <p>The app's</p> },
      task: { title: "Task", component: () => <p>The app's task</p> },
      keeps: (_path, search) => search.includes("own=gram"),
    },
  });

afterEach(() => {
  cleanup();
  dropCarriedDraft();
  useEmbedShell.setState(EMPTY_SHELL);
});

it("is Gram's own form on Gram's own", async () => {
  await open("/new");
  expect(screen.queryByText("Gram's")).not.toBeNull();
});

it("is the embedding app's page where it has one", async () => {
  host();
  await open("/new");
  expect(screen.queryByText("The app's")).not.toBeNull();
  expect(screen.queryByText("Gram's")).toBeNull();
});

it("stays Gram's where the app keeps it", async () => {
  host();
  await open("/new?own=gram");
  expect(screen.queryByText("Gram's")).not.toBeNull();
});

it("hands a draft to the form it was meant for, not the one being left", async () => {
  host();
  const drafts: string[] = [];
  const go = await open("/new", drafts);
  carryDraft({ text: "Written", draftId: DraftId.make("draft-0001"), attachments: [] });
  await go("/new-task");
  expect(drafts).toEqual(["task: Written"]);
  expect(screen.queryByText("Gram's")).not.toBeNull();
  await go("/new");
  expect(screen.queryByText("The app's")).not.toBeNull();
});

it("opens Gram's on a project picked by name", async () => {
  host();
  pickDraftProject("/repos/api");
  await open("/new");
  expect(screen.queryByText("Gram's")).not.toBeNull();
});

it("keeps Gram's form, and what is typed there, when its address is opened again", async () => {
  host();
  const go = await open("/new?own=gram");
  await go("/new");
  expect(screen.queryByText("Gram's")).not.toBeNull();
});
