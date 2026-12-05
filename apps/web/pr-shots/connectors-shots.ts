import { openPanelTab } from "../e2e/panel-tab";
import type { Shot } from "./shots";

// Connectors in a thread's panel, and Settings → Connectors' own-config table with the mock's
// servers in every agent: wide enough for a column per agent, and narrow enough that each row
// stacks its agents' cells.

export const CONNECTORS_SHOTS: readonly Shot[] = [
  ...(
    [
      ["wide", 1440],
      ["narrow", 860],
    ] as const
  ).map(([size, width]): Shot => ({
    name: `settings-connectors-${size}`,
    title: `Settings → Connectors at ${width} px: each agent's own servers side by side`,
    open: async (page) => {
      await page.setViewportSize({ width, height: 1500 });
      await page.goto("/settings/connectors");
      await page.getByRole("table", { name: "MCP servers by agent" }).waitFor();
    },
  })),
  {
    name: "connectors-cold",
    title: "The Connectors tab of an archived thread with no session running",
    open: async (page) => {
      await page.goto("/t/t-deps");
      const panel = page.getByTestId("right-panel");
      await openPanelTab(panel, "Connectors");
      // Before: the bare empty state. After: the reason, over the agent's configured servers.
      await panel
        .getByText("Start the thread to see its connectors.")
        .or(panel.getByTestId("connectors-snapshot"))
        .first()
        .waitFor();
    },
    element: (page) => page.getByTestId("right-panel"),
  },
];
