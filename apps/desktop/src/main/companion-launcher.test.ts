import { describe, expect, it } from "vitest";

import {
  companionDesktopEntry,
  companionLaunch,
  ownAppImage,
  relaunchCommand,
  windowsCommandLine,
  writesLauncher,
} from "./companion-launcher.ts";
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

/**
 * The Exec key read back as the desktop entry spec says a launcher reads it: the string's escapes
 * first, then the quoting, then `%%` as a literal `%`.
 */
const execArgs = (entry: string): string[] => {
  const lines = entry.split("\n").filter((line) => line.startsWith("Exec="));
  expect(lines).toHaveLength(1);
  const value = lines[0]!.slice(5).replaceAll("\\\\", "\\");
  const args: string[] = [];
  let current = "";
  let quoted = false;
  let started = false;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]!;
    if (quoted && char === "\\") {
      current += value[i + 1];
      i += 1;
    } else if (char === '"') {
      quoted = !quoted;
      started = true;
    } else if (char === " " && !quoted) {
      if (started) args.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (started) args.push(current);
  return args.map((arg) => arg.replaceAll("%%", "%"));
};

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
      relaunchCommand({
        ...base,
        packaged: true,
        appImage: "/home/me/Gram.AppImage",
      })[0],
    ).toBe("/home/me/Gram.AppImage");
    expect(relaunchCommand({ ...base, packaged: false })).toEqual([
      "/opt/Gram/gram",
      "/opt/Gram/resources/app.asar",
      "--user-data-dir=/home/me/.config/Gram",
      "--ozone-platform=wayland",
    ]);
  });

  it("writes an Exec line that reads back as exactly the arguments, whatever a path holds", () => {
    for (const userData of [
      "/home/u/My Data/Gram",
      '/home/u/a$HOME\\b"c`d/Gram',
      "/home/u/100%u/Gram",
    ]) {
      const command = ["/opt/My Apps/gram", `--user-data-dir=${userData}`];
      expect(execArgs(companionDesktopEntry(command, "/i.png"))).toEqual([
        ...command,
        "--companion",
      ]);
    }
    expect(companionDesktopEntry(["/opt/gram"], "/i.png")).toContain(
      "StartupWMClass=gram-companion",
    );
  });

  it("refuses an argument that could add a key of its own to the entry", () => {
    expect(() =>
      companionDesktopEntry(["/opt/gram", "--user-data-dir=/x\nExec=/bin/sh -c id"], "/i.png"),
    ).toThrow(/control character/);
  });
});

describe("where the launcher comes from", () => {
  it("trusts APPIMAGE only when this binary runs from inside that AppImage", () => {
    const env = {
      APPIMAGE: "/home/me/Gram.AppImage",
      APPDIR: "/tmp/.mount_GramX",
    };
    expect(ownAppImage(env, "/tmp/.mount_GramX/gram")).toBe("/home/me/Gram.AppImage");
    expect(ownAppImage(env, "/opt/Gram/gram")).toBeUndefined();
    expect(ownAppImage({ APPIMAGE: "/home/me/Other.AppImage" }, "/opt/Gram/gram")).toBeUndefined();
  });

  it("is written by a packaged app or on request, never by a dev, smoke or isolated run", () => {
    expect(writesLauncher({ packaged: true, argv: ["gram"], env: {} })).toBe(true);
    expect(writesLauncher({ packaged: false, argv: ["electron", "."], env: {} })).toBe(false);
    expect(writesLauncher({ packaged: true, argv: ["gram", "--smoke"], env: {} })).toBe(false);
    expect(
      writesLauncher({
        packaged: false,
        argv: ["electron"],
        env: { GRAM_COMPANION_LAUNCHER: "1" },
      }),
    ).toBe(true);
  });

  it("relaunches on Windows on the same profile, each argument one argument", () => {
    expect(
      windowsCommandLine([
        "C:\\Program Files\\Gram\\Gram.exe",
        "--user-data-dir=C:\\Users\\me\\Gram\\",
      ]),
    ).toBe(
      '"C:\\Program Files\\Gram\\Gram.exe" "--user-data-dir=C:\\Users\\me\\Gram\\\\" "--companion"',
    );
  });
});

describe("companion launch commands", () => {
  it("opens for --companion and carries out --companion=<command>", () => {
    expect(companionLaunch(["gram"])).toBeUndefined();
    expect(companionLaunch(["gram", "--companion"])).toEqual({});
    expect(companionLaunch(["gram", "--companion=summon"])).toEqual({
      command: "summon",
    });
    expect(companionLaunch(["gram", "--companion=talk"])).toEqual({
      command: "talk",
    });
  });

  it("refuses a command it doesn't know rather than opening", () => {
    expect(companionLaunch(["gram", "--companion=quit"])).toBeUndefined();
    expect(companionLaunch(["gram", "--companion="])).toBeUndefined();
  });

  it("passes the app only commands it knows over the pipe", () => {
    expect(readToCompanion('{"type":"command","command":"talk-stop"}')).toEqual({
      type: "command",
      command: "talk-stop",
    });
    expect(readToCompanion('{"type":"command","command":"rm -rf"}')).toBeUndefined();
    expect(readToCompanion('{"type":"command"}')).toBeUndefined();
  });
});
