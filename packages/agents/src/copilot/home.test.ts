import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copilotHomeProblem, prepareCopilotHome, removeCopilotCredential } from "./home.ts";
import { copilotDeviceIdFile, copilotHome } from "./runtime.ts";

let base = "";
afterEach(() => {
  if (base !== "" && existsSync(base)) chmodSync(base, 0o700);
  rmSync(base, { recursive: true, force: true });
});

const scratch = () => {
  base = mkdtempSync(join(tmpdir(), "gram-copilot-home-"));
  return base;
};

describe("Gram's Copilot home and links", () => {
  it("makes nothing through a home that is a link, and says why", () => {
    const dir = scratch();
    const own = join(dir, "own");
    mkdirSync(own);
    const home = copilotHome(dir);
    symlinkSync(own, home.root);
    prepareCopilotHome(home);
    expect(existsSync(join(own, "gh-config-none"))).toBe(false);
    expect(copilotHomeProblem(home)).toContain(home.root);
  });

  it("removes nothing through a home or a config.json that is a link", () => {
    const dir = scratch();
    const own = join(dir, "own");
    mkdirSync(own);
    writeFileSync(join(own, "config.json"), "the person's own");
    const home = copilotHome(dir);
    symlinkSync(own, home.root);
    expect(removeCopilotCredential(home)).toMatchObject({ gone: false });
    expect(existsSync(join(own, "config.json"))).toBe(true);

    rmSync(home.root);
    prepareCopilotHome(home);
    symlinkSync(join(own, "config.json"), home.credentialFile);
    expect(removeCopilotCredential(home)).toMatchObject({ gone: false });
    expect(existsSync(join(own, "config.json"))).toBe(true);
    expect(copilotHomeProblem(home)).toContain(home.credentialFile);
  });

  it("names the file, never throws, when it can't remove the sign-in", () => {
    const dir = scratch();
    const home = prepareCopilotHome(copilotHome(dir));
    writeFileSync(home.credentialFile, "{}");
    chmodSync(home.root, 0o500);
    try {
      const removal = removeCopilotCredential(home);
      expect(removal.gone).toBe(false);
      if (!removal.gone) expect(removal.problem).toContain(home.credentialFile);
    } finally {
      chmodSync(home.root, 0o700);
    }
    rmSync(home.credentialFile);
    mkdirSync(home.credentialFile);
    expect(removeCopilotCredential(home)).toMatchObject({ gone: false });
    expect(lstatSync(home.credentialFile).isDirectory()).toBe(true);
  });

  it("doesn't open a settings file that isn't a plain file", () => {
    const dir = scratch();
    const home = prepareCopilotHome(copilotHome(dir));
    execFileSync("mkfifo", [join(home.root, "settings.json")]);
    expect(copilotHomeProblem(home)).toContain("settings.json");
  });
});

describe("the device id the runtime keeps outside Gram's home", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is named where the runtime writes it: XDG_CACHE_HOME on Linux when it is set", () => {
    expect(copilotDeviceIdFile("/home/p", "linux", "/home/p/xdg")).toBe(
      "/home/p/xdg/Microsoft/DeveloperTools/deviceid",
    );
    vi.stubEnv("XDG_CACHE_HOME", undefined);
    expect(copilotDeviceIdFile("/home/p", "linux", undefined)).toBe(
      "/home/p/.cache/Microsoft/DeveloperTools/deviceid",
    );
    expect(copilotDeviceIdFile("/home/p", "linux", "relative")).toBe(
      "/home/p/.cache/Microsoft/DeveloperTools/deviceid",
    );
    expect(copilotDeviceIdFile("/Users/p", "darwin", "/Users/p/xdg")).toBe(
      "/Users/p/Library/Application Support/Microsoft/DeveloperTools/deviceid",
    );
    expect(copilotDeviceIdFile("C:\\Users\\p", "win32", undefined)).toBeUndefined();
  });
});
