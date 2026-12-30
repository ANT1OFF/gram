// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { expect, it } from "vitest";

import { useDraftStore } from "@/stores/drafts";
import { type Outgoing, useOutgoingStore } from "@/stores/outgoing";

import { forgetUnsent } from "./forget-unsent";

const T = "t-1" as ThreadId;
const waiting: Outgoing = {
  id: "m-1",
  base: "/",
  threadId: T,
  input: { text: "Ada's words" },
  typed: "Ada's words",
  how: "send",
  place: "conversation",
  at: 1,
  state: "failed",
};

it("leaves nothing written in the page or the tab, whatever changes after", () => {
  useDraftStore.getState().setText(T, "Ada's draft");
  useOutgoingStore.getState().add(waiting);
  expect(JSON.stringify({ ...sessionStorage })).toContain("Ada");
  forgetUnsent();
  expect(useDraftStore.getState().text).toEqual({});
  expect(useOutgoingStore.getState().all).toEqual([]);
  useDraftStore.getState().setText(T, "Ada typed on");
  useOutgoingStore.getState().add(waiting);
  expect(JSON.stringify({ ...sessionStorage })).not.toContain("Ada");
});
