// @vitest-environment happy-dom
import { ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createChannel } from "@/api/channel";
import { renderWithRouter } from "@/panels/test-utils";

import { SideChip, SidePanel, sideTabs } from "./companion-side";
import { useCompanion } from "./companion-store";

function Viewer() {
  const side = useCompanion((s) => s.side);
  const tabs = sideTabs(side, side.preview !== undefined);
  return (
    <>
      <SideChip tabs={tabs} />
      <SidePanel tabs={tabs} talkTo={undefined} tasks={[]} />
    </>
  );
}

afterEach(() => {
  cleanup();
  useCompanion.setState(useCompanion.getInitialState());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("follows a preview's page only while its picture is on show, and folds to a chip", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const feeds: AbortSignal[] = [];
  renderWithRouter(<Viewer />, {
    browserViewFeed(_, signal) {
      feeds.push(signal);
      return createChannel(signal);
    },
  });
  const open = () => feeds.filter((signal) => !signal.aborted).length;
  expect(screen.queryByTestId("companion-side")).toBeNull();
  await act(async () =>
    useCompanion.getState().showSide("preview", { preview: ThreadId.make("t"), activity: true }),
  );
  expect(open()).toBe(1);

  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  expect(open()).toBe(0);
  hidden.mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(open()).toBe(1);

  fireEvent.click(screen.getByRole("tab", { name: "Activity" }));
  expect(open()).toBe(0);
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }));
  expect(open()).toBe(1);

  fireEvent.click(screen.getByRole("button", { name: "Minimise" }));
  expect(open()).toBe(0);
  expect(screen.queryByTestId("companion-side")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show Preview" }));
  expect(open()).toBe(1);
});
