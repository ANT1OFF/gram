// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { useLayoutStore } from "./layout";

describe("layout storage", () => {
  it("persists panel width and rehydrates it from browser storage", async () => {
    expect(useLayoutStore.persist.getOptions().storage).toBeDefined();
    useLayoutStore.getState().setPanelWidth(420);
    const saved = window.localStorage.getItem("gram.layout")!;
    expect(JSON.parse(saved).state.panelWidth).toBe(420);
    useLayoutStore.getState().setPanelWidth(320);
    window.localStorage.setItem("gram.layout", saved);
    await useLayoutStore.persist.rehydrate();
    expect(useLayoutStore.getState().panelWidth).toBe(420);
  });

  it("forgets what the Board kept, and keeps the rest", async () => {
    window.localStorage.setItem(
      "gram.layout",
      JSON.stringify({
        state: {
          boardArchivedShown: ["w-1"],
          workspacesCollapsedNodes: ["board:w-1"],
          panelWidth: 400,
        },
        version: 1,
      }),
    );
    await useLayoutStore.persist.rehydrate();
    const state = useLayoutStore.getState() as unknown as Record<string, unknown>;
    expect(state["boardArchivedShown"]).toBeUndefined();
    expect(state["panelWidth"]).toBe(400);
    // The next write leaves the old fields out of storage.
    useLayoutStore.getState().setPanelWidth(410);
    const saved = JSON.parse(window.localStorage.getItem("gram.layout")!).state;
    expect(saved).not.toHaveProperty("boardArchivedShown");
    expect(saved).not.toHaveProperty("workspacesCollapsedNodes");
  });
});
