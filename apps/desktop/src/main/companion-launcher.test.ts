import { describe, expect, it } from "vitest";

import { companionDesktopEntry, relaunchCommand } from "./companion-launcher.ts";
import { readToCompanion } from "./companion-protocol.ts";

const boot = (url: string) =>
  readToCompanion(JSON.stringify({ type: "boot", url, storePath: "/s" }));

describe("the companion's boot URL over its pipe", () => {
  it("is taken only for the app's own loopback server", () => {
    expect(boot("http://127.0.0.1:4317/?boot=t")).toEqual({
      type: "boot",
      url: "http://127.0.0.1:4317/?boot=t",
      storePath: "/s",
    });
    expect(boot("https://example.org/?boot=t")).toBeUndefined();
    expect(boot("http://192.168.1.2:4317/?boot=t")).toBeUndefined();
  });
});

describe("the companion's launcher entry", () => {
  const base = {
    execPath: "/opt/Gram/gram",
    argv: ["/opt/Gram/gram", "--ozone-platform=wayland", "--remote-debugging-port=9"],
    appPath: "/opt/Gram/resources/app.asar",
    appImage: undefined,
    userData: "/home/me/.config/Gram",
  };

  it("launches this app on its own profile, never with this launch's other switches", () => {
    expect(relaunchCommand({ ...base, packaged: true })).toEqual([
      "/opt/Gram/gram",
      "--user-data-dir=/home/me/.config/Gram",
    ]);
    expect(
      relaunchCommand({ ...base, packaged: true, appImage: "/home/me/Gram.AppImage" })[0],
    ).toBe("/home/me/Gram.AppImage");
    expect(relaunchCommand({ ...base, packaged: false })).toEqual([
      "/opt/Gram/gram",
      "/opt/Gram/resources/app.asar",
      "--user-data-dir=/home/me/.config/Gram",
      "--ozone-platform=wayland",
    ]);
  });

  it("quotes paths with spaces and asks for the companion under its own window class", () => {
    const entry = companionDesktopEntry(["/opt/My Apps/gram"], "/i.png");
    expect(entry).toContain('Exec="/opt/My Apps/gram" --companion');
    expect(entry).toContain("StartupWMClass=gram-companion");
  });
});
