/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, Tray: vi.fn() }));

const { dndUntilLabel, trayMenu } = await import("./companion-tray.ts");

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
          { id: "ws-2", name: "atlas" },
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
      ["atlas", "radio", true],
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

  it("lists the hosted companions first, also when there is no workspace", () => {
    const pickWorkspace = vi.fn();
    const hosted = [{ id: "hosted:one", name: "Acme on Example" }];
    const menu = trayMenu(
      { ...actions, pickWorkspace },
      { workspaces: [], hosted, current: "hosted:one" },
    );
    const submenu = menu.find((item) => item.label === "Workspace")?.submenu;
    if (!Array.isArray(submenu)) throw new Error("no Workspace submenu");
    expect(submenu[0]).toMatchObject({ label: "Acme on Example", type: "radio", checked: true });
    submenu[0]?.click?.(undefined as never, undefined, undefined as never);
    expect(pickWorkspace).toHaveBeenCalledWith("hosted:one");
  });

  it("has no Workspace menu until the page has listed some", () => {
    expect(
      trayMenu({ ...actions, pickWorkspace: vi.fn() }, undefined).map((i) => i.label),
    ).not.toContain("Workspace");
  });
});

const submenuOf = (menu: ReturnType<typeof trayMenu>) => {
  const item = menu.find((each) => String(each.label).startsWith("Do not disturb"));
  if (!Array.isArray(item?.submenu)) throw new Error("no Do not disturb submenu");
  return { label: item.label, items: item.submenu };
};

describe("the tray's do not disturb", () => {
  const at = new Date(2026, 11, 2, 14, 32).getTime();
  it("offers the times while off, and a pick reaches the companion", () => {
    const doNotDisturb = vi.fn();
    const { label, items } = submenuOf(
      trayMenu({ ...actions, doNotDisturb }, undefined, undefined, at),
    );
    expect(label).toBe("Do not disturb");
    expect(items.map((item) => item.label)).toEqual([
      "For 30 minutes",
      "For 1 hour",
      "Until 08:00 tomorrow",
      "Until I turn it off",
    ]);
    items[1]?.click?.(undefined as never, undefined, undefined as never);
    expect(doNotDisturb).toHaveBeenCalledWith("1h");
  });
  it("says until when and how many wait while on, and turns off", () => {
    const doNotDisturb = vi.fn();
    const { label, items } = submenuOf(
      trayMenu({ ...actions, doNotDisturb }, undefined, { dnd: at + 60 * 60_000, waiting: 2 }, at),
    );
    expect(label).toBe("Do not disturb (on)");
    expect(items.slice(0, 3).map((item) => item.label)).toEqual([
      "On until 15:32",
      "2 waiting",
      "Turn off",
    ]);
    items[2]?.click?.(undefined as never, undefined, undefined as never);
    expect(doNotDisturb).toHaveBeenCalledWith("end");
  });
  it("reads as off once its time has passed", () => {
    const { label } = submenuOf(
      trayMenu({ ...actions, doNotDisturb: vi.fn() }, undefined, { dnd: at - 1, waiting: 0 }, at),
    );
    expect(label).toBe("Do not disturb");
  });
  it("names tomorrow", () => {
    expect(dndUntilLabel(new Date(2026, 11, 3, 8).getTime(), at)).toBe("until tomorrow 08:00");
    expect(dndUntilLabel("off", at)).toBe("until you turn it off");
  });
});
