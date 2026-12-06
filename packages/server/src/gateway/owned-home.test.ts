// How the owned-home reset is started, and what its failure is: the packaged app runs no script it
// is handed (its RunAsNode fuse is off), so the walk starts from the walker file the build ships,
// and a walk that gives no answer refuses that agent's start alone.
import { describe, expect, it } from "@effect/vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { AgentUnavailable } from "@gram/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { prepareOwnedAntigravityHome } from "./antigravity-owned-home.ts";
import { APP_EXECUTABLE_ENV, OWNED_WALKER_FLAG } from "../host/launch-args.ts";
import { prepareOwnedGrokHome } from "./grok-owned-home.ts";
import { resetTesting, walkerCommand, walkerEntry, walkerEnv } from "./owned-home.ts";

describe("the owned-home reset's process", () => {
  it("starts from the walker file the build ships, never from script text", () => {
    const command = walkerCommand();
    expect(command.file).toBe(process.execPath);
    expect(command.args[0]).toBe(walkerEntry());
    expect(existsSync(walkerEntry())).toBe(true);
    for (const flag of ["-e", "--eval", "-p", "--print", "-"])
      expect(command.args).not.toContain(flag);
  });

  it("carries its switch, so the packaged app runs the walker or nothing", () => {
    expect(walkerCommand().args).toContain(OWNED_WALKER_FLAG);
  });

  it("carries none of the server's state into the walker's environment", () => {
    const profile = "/tmp/gram-owned-walker-x";
    const env = walkerEnv(profile, {
      PATH: "/usr/bin",
      GRAM_DATA_DIR: "/real/gram-state",
      GRAM_SMOKE: "1",
      HOME: "/Users/someone",
      XDG_CONFIG_HOME: "/Users/someone/.config",
      CLAUDE_CONFIG_DIR: "/Users/someone/.claude",
      CODEX_HOME: "/Users/someone/.codex",
      GH_CONFIG_DIR: "/Users/someone/.config/gh",
      [APP_EXECUTABLE_ENV]: "/Applications/Gram.app/Contents/MacOS/Gram",
    });
    expect(env).toMatchObject({ PATH: "/usr/bin", GRAM_DATA_DIR: profile, HOME: profile });
    for (const gone of ["GRAM_SMOKE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "GH_CONFIG_DIR"])
      expect(env).not.toHaveProperty(gone);
    expect(env).not.toHaveProperty(APP_EXECUTABLE_ENV);
    expect(Object.values(env).filter((value) => value.includes("someone"))).toEqual([]);
    expect(Object.values(env).filter((value) => value.includes("/real/"))).toEqual([]);
  });

  it("under Electron starts the app's own executable, never the utility process's helper", () => {
    const app = "/Applications/Gram.app/Contents/MacOS/Gram";
    expect(walkerCommand({ [APP_EXECUTABLE_ENV]: app }, true).file).toBe(app);
    // Under Node the name carries no weight: the walker runs on this process's own runtime.
    expect(walkerCommand({ [APP_EXECUTABLE_ENV]: app }, false).file).toBe(process.execPath);
    expect(walkerCommand({}, true).file).toBe(process.execPath);
  });

  it("gives each walk a profile of its own and removes it after", async () => {
    const root = mkdtempSync(join(tmpdir(), "gram-owned-profile-"));
    const seen = join(root, "seen");
    // The real walker, after noting the profile it was handed and writing in it as Chromium would.
    const walker = join(root, "walker.mjs");
    writeFileSync(
      walker,
      `import * as fs from "node:fs";
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ profile, env: process.env }));
fs.mkdirSync(profile + "/GPUCache");
await import(${JSON.stringify(pathToFileURL(walkerEntry()).href)});
`,
    );
    resetTesting.command = { file: process.execPath, args: [walker] };
    const realData = join(root, "data");
    const before = process.env["GRAM_DATA_DIR"];
    process.env["GRAM_DATA_DIR"] = realData;
    try {
      const home = join(root, "home");
      mkdirSync(home);
      await Effect.runPromise(prepareOwnedAntigravityHome(realData, home, { HOME: home }));
      const { profile, env } = JSON.parse(readFileSync(seen, "utf8")) as {
        profile: string;
        env: Record<string, string>;
      };
      expect(profile.startsWith(realData)).toBe(false);
      expect(existsSync(profile)).toBe(false);
      // Nothing in its environment leads to the real data folder: a launch gone astray that
      // started the app would find only the throwaway profile.
      expect(env["GRAM_DATA_DIR"]).toBe(profile);
      expect(env["HOME"]).toBe(profile);
      expect(Object.values(env).filter((value) => value.includes(realData))).toEqual([]);
    } finally {
      if (before === undefined) delete process.env["GRAM_DATA_DIR"];
      else process.env["GRAM_DATA_DIR"] = before;
      resetTesting.command = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const [agent, prepare] of [
    ["antigravity", prepareOwnedAntigravityHome],
    ["grok", prepareOwnedGrokHome],
  ] as const)
    it.effect(`a walk that gives no answer refuses ${agent}'s start alone, saying so`, () =>
      Effect.gen(function* () {
        const root = mkdtempSync(join(tmpdir(), "gram-owned-silent-"));
        const home = join(root, "home");
        mkdirSync(home);
        // A walker that ends without answering, as the packaged app did with `-e`.
        const silent = join(root, "silent.cjs");
        writeFileSync(silent, "process.exit(0);\n");
        resetTesting.command = { file: process.execPath, args: [silent] };
        try {
          const exit = yield* Effect.exit(prepare(join(root, "data"), home, { HOME: home }));
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            // A failure of the agent's own, which a caller listing another agent's models or
            // starting another agent's thread passes over; never a defect, which none catches.
            expect(Cause.hasDies(exit.cause)).toBe(false);
            const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
            expect(failure).toBeInstanceOf(AgentUnavailable);
            expect(failure?.agent).toBe(agent);
            expect(failure?.message).toMatch(/the reset gave no answer: its process ended/);
          }
        } finally {
          resetTesting.command = undefined;
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );
});
