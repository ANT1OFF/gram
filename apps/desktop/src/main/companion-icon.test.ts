/* oxlint-disable anti-slop/no-module-mocking -- Electron runs only inside its own binary, so the test stands in for it */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ nativeImage: {} }));

const { companionIconPath, companionTrayIconFile } = await import("./companion-icon.ts");

const has =
  (...names: string[]) =>
  (path: string) =>
    names.some((name) => path.endsWith(`/${name}`));

describe("companion icon files", () => {
  it("gives macOS's menu bar the template and every other tray the companion's own icon", () => {
    const all = has("companion.png", "companionTemplate.png", "gift.png");
    expect(companionTrayIconFile("darwin", "/icons", all)).toEqual({
      path: "/icons/companionTemplate.png",
      template: true,
    });
    for (const platform of ["linux", "win32"] as const)
      expect(companionTrayIconFile(platform, "/icons", all)).toEqual({
        path: "/icons/companion.png",
        template: false,
      });
  });

  it("falls back to Gram's icon when the companion's files are missing", () => {
    const gramOnly = has("gift.png");
    expect(companionTrayIconFile("darwin", "/icons", gramOnly)).toEqual({
      path: "/icons/gift.png",
      template: false,
    });
    expect(companionIconPath("/icons", gramOnly)).toBe("/icons/gift.png");
  });
});
