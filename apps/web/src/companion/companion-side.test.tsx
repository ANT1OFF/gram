// @vitest-environment happy-dom
import { ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createChannel } from "@/api/channel";
import type { ComputerViewFeedEvent } from "@/api/computer-view/types";
import { renderWithRouter } from "@/panels/test-utils";

import { SideChip, SidePanel, sideTabs, useSharedScreen } from "./companion-side";
import { useCompanion } from "./companion-store";

function Viewer() {
  const state = useSharedScreen();
  const side = useCompanion((s) => s.side);
  const props = { screen: state, tabs: sideTabs(side, state, side.preview !== undefined) };
  return (
    <>
      <SideChip {...props} />
      <SidePanel {...props} talkTo={undefined} tasks={[]} />
    </>
  );
}

afterEach(() => {
  cleanup();
  useCompanion.setState(useCompanion.getInitialState());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const image = () => screen.getByTestId("companion-side-frame");
const announce = (threadId: ThreadId) => ({
  type: "screen" as const,
  screen: { threadId, width: 16, height: 10 },
});
const frame = (jpeg: string) => ({ type: "frame" as const, width: 16, height: 10, jpeg });

it("releases hidden pictures, ignores unconfirmed owners and resumes on a new feed", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const first = ThreadId.make("first");
  const second = ThreadId.make("second");
  const status = createChannel<ComputerViewFeedEvent>();
  let frames = createChannel<ComputerViewFeedEvent>();
  let preview: AbortSignal | undefined;
  renderWithRouter(<Viewer />, {
    computerViewFeed(signal, withFrames = true) {
      if (withFrames) return (frames = createChannel<ComputerViewFeedEvent>(signal));
      signal.addEventListener("abort", status.close);
      return status;
    },
    browserViewFeed(_, signal) {
      preview = signal;
      return createChannel(signal);
    },
  });
  const initial = frames;
  await act(async () => status.push(announce(first)));
  expect(frames).toBe(initial);
  fireEvent.click(screen.getByTestId("companion-side-chip"));
  await act(async () => {
    frames.push(announce(second));
    frames.push(frame("wrong"));
  });
  expect(image().hasAttribute("src")).toBe(false);
  await act(async () => {
    frames.push(announce(first));
    frames.push(frame("first"));
  });
  const old = image();
  expect(old.getAttribute("src")).toContain("first");
  const previous = frames;
  await act(async () => status.push(announce(second)));
  expect(previous.closed).toBe(true);
  expect(old.hasAttribute("src")).toBe(false);
  expect(image().hasAttribute("src")).toBe(false);
  await act(async () => {
    frames.push(announce(second));
    frames.push(frame("second"));
  });
  expect(image().getAttribute("src")).toContain("second");
  await act(async () => {
    frames.push({ type: "dropped" });
    frames.push(frame("stale"));
  });
  expect(image().hasAttribute("src")).toBe(false);

  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(frames.closed).toBe(true);
  expect(status.closed).toBe(false);
  expect(screen.queryByTestId("companion-side-frame")).toBeNull();
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(image().hasAttribute("src")).toBe(false);
  await act(async () => {
    frames.push(announce(second));
    frames.push(frame("fresh"));
  });
  expect(image().getAttribute("src")).toContain("fresh");
  act(() => useCompanion.getState().showSide("preview", { preview: second }));
  expect(frames.closed).toBe(true);
  expect(preview?.aborted).toBe(false);
  fireEvent.click(screen.getByRole("tab", { name: "Screen" }));
  expect(preview?.aborted).toBe(true);
  expect(frames.closed).toBe(false);
  act(() => useCompanion.getState().minimiseSide());
  expect(frames.closed).toBe(true);
  expect(status.closed).toBe(false);
});
