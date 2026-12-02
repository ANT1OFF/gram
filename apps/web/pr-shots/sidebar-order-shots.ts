import { expect } from "@playwright/test";

import { openRealisticMorning } from "./realistic";
import type { Shot } from "./shots";

// The sidebar's order held under the pointer: a solo thread that turns active while the pointer
// rests on it stays where it was instead of jumping to the top of its list.

export const SIDEBAR_ORDER_SHOTS: readonly Shot[] = [
  {
    name: "sidebar-order-held",
    title:
      "The pointer on the last solo thread as it turns active: the row stays under the pointer while the pointer is over the sidebar",
    open: async (page) => {
      await openRealisticMorning(page);
      const section = page.getByTestId("overview-section-solo");
      const toggle = section.getByRole("button", { expanded: false }).first();
      if (await toggle.isVisible()) await toggle.click();
      // The listed solo rows, not the Archived or Snoozed folds under them.
      const listed = section.locator(
        '[data-testid="overview-solo"]:not([data-testid="overview-parked"] *):not([data-testid="overview-snoozed"] *)',
      );
      const last = listed.last();
      await last.waitFor();
      const threadId = await last.getAttribute("data-thread-id");
      if (threadId === null) throw new Error("the last solo row has no thread id");
      await last.hover();
      // A minute on from the page's held clock: the latest activity of any solo thread.
      await page.evaluate(
        (id) => window.gramMock!.simulateLastActivity(id as never, Date.now() + 60_000),
        threadId,
      );
      await expect(section.locator(`[data-thread-id="${threadId}"]`)).toContainText("now");
    },
    element: (page) => page.getByTestId("overview-sidebar"),
  },
];
