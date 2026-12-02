/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, Tray: vi.fn() }));

const { trayMenu } = await import("./companion-tray.ts");

const actions = {
  toggleShown: () => undefined,
  showApp: () => undefined,
  close: () => undefined,
  quit: () => undefined,
};

describe("the companion's tray menu", () => {
  it("lists the workspaces with the current one checked, and a pick switches to it", () => {
    const pickWorkspace = vi.fn();
    const menu = trayMenu(
      { ...actions, pickWorkspace },
      {
        workspaces: [
          { id: "ws-1", name: "gram" },
          { id: "ws-2", name: "mmz" },
        ],
        current: "ws-2",
      },
    );
    const submenu = menu.find((item) => item.label === "Workspace")?.submenu;
    if (!Array.isArray(submenu)) throw new Error("no Workspace submenu");
    expect(submenu.map((item) => [item.label, item.type, item.checked])).toEqual([
      ["All workspaces", "radio", false],
      [undefined, "separator", undefined],
      ["gram", "radio", false],
      ["mmz", "radio", true],
    ]);
    submenu[2]?.click?.(undefined as never, undefined, undefined as never);
    expect(pickWorkspace).toHaveBeenCalledWith("ws-1");
    submenu[0]?.click?.(undefined as never, undefined, undefined as never);
    expect(pickWorkspace).toHaveBeenCalledWith("*");
  });

  it("lists the focuses under the workspaces, and a pick turns to one", () => {
    const pickWorkspace = vi.fn();
    const menu = trayMenu(
      { ...actions, pickWorkspace },
      {
        workspaces: [{ id: "ws-1", name: "gram" }],
        focuses: [{ id: "focus:source", name: "Source" }],
        current: "focus:source",
      },
    );
    const submenu = menu.find((item) => item.label === "Workspace")?.submenu;
    if (!Array.isArray(submenu)) throw new Error("no Workspace submenu");
    expect(submenu.slice(3).map((item) => [item.label, item.type, item.checked])).toEqual([
      [undefined, "separator", undefined],
      ["Focus", undefined, undefined],
      ["Source", "radio", true],
    ]);
    submenu[5]?.click?.(undefined as never, undefined, undefined as never);
    expect(pickWorkspace).toHaveBeenCalledWith("focus:source");
  });

  it("has no Workspace menu until the page has listed some", () => {
    expect(
      trayMenu({ ...actions, pickWorkspace: vi.fn() }, undefined).map((i) => i.label),
    ).not.toContain("Workspace");
  });
});
