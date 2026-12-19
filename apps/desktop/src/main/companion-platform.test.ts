import { describe, expect, it } from "vitest";

import { companionPlatform } from "./companion-platform.ts";

describe("the companion on each desktop", () => {
  it("never hides the app's Dock icon on macOS, and keeps a menu-bar-sized tray icon", () => {
    const mac = companionPlatform("darwin");
    expect(mac.allSpaces?.skipTransformProcessType).toBe(true);
    expect(mac.trayIconSize).toBeLessThanOrEqual(22);
  });

  it("is its own app: a taskbar group of its own on Windows, its own process on Linux", () => {
    expect(companionPlatform("win32")).toMatchObject({
      taskbar: true,
      appId: "dev.gram.companion",
    });
    expect(companionPlatform("linux").ownProcess).toBe(true);
    expect(companionPlatform("darwin").ownProcess).toBe(false);
  });
});
