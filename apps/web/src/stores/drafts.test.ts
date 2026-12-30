// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { afterEach, expect, it } from "vitest";

import { setPagePerson } from "@/api/page-person";

import { useDraftStore } from "./drafts";

const T = "t-1" as ThreadId;
const reload = () => {
  const kept = sessionStorage.getItem("gram.drafts")!;
  useDraftStore.setState({ text: {}, edits: {} });
  sessionStorage.setItem("gram.drafts", kept);
  return useDraftStore.persist.rehydrate();
};
afterEach(() => {
  setPagePerson(undefined);
  sessionStorage.clear();
  useDraftStore.setState({ text: {}, edits: {} });
});

it("keeps a draft over a reload for who wrote it, and from the next person in the tab", async () => {
  setPagePerson("ada");
  useDraftStore.getState().setText(T, "Ada's draft");
  await reload();
  expect(useDraftStore.getState().text[T]).toBe("Ada's draft");
  setPagePerson("grace");
  await reload();
  expect(useDraftStore.getState().text[T]).toBeUndefined();
});

it("keeps one from before the page knew who was signed in", async () => {
  sessionStorage.setItem(
    "gram.drafts",
    JSON.stringify({ state: { text: { [T]: "Half written" } }, version: 1 }),
  );
  setPagePerson("ada");
  await useDraftStore.persist.rehydrate();
  expect(useDraftStore.getState().text[T]).toBe("Half written");
});
