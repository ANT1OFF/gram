import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CopilotRuntimeLost,
  CopilotUnavailable,
  startCopilotRuntime,
  type CopilotRuntimeTiming,
} from "./owned-runtime.ts";
import { bundledCopilotRuntime, copilotHome, type CopilotLaunch } from "./runtime.ts";
import { prepareCopilotHome } from "./home.ts";

type Json = Record<string, unknown>;

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const folders: Array<string> = [];
const starts: Array<() => Json | undefined> = [];
afterEach(() => {
  for (const start of starts.splice(0)) {
    const pid = start()?.["pid"];
    if (typeof pid === "number" && running(pid)) process.kill(pid, "SIGKILL");
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** Synthetic credentials and settings a Gram server's environment may carry. */
const PERSON_ENV = {
  GH_TOKEN: "synthetic-gh-token",
  GITHUB_TOKEN: "synthetic-github-token",
  COPILOT_GITHUB_TOKEN: "synthetic-copilot-token",
  GITHUB_COPILOT_API_TOKEN: "synthetic-api-token",
  COPILOT_API_URL: "http://127.0.0.1:9/never",
  GH_CONFIG_DIR: "/person/.config/gh",
  COPILOT_HOME: "/person/.copilot",
};

const QUICK: CopilotRuntimeTiming = {
  pingEveryMs: 20,
  pingTimeoutMs: 300,
  stopGraceMs: 300,
  callTimeoutMs: 1_000,
};

/** A fake runtime (`runtime-fake.ts`) in a scratch folder of its own. */
const fakeLaunch = (extraEnv: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-copilot-"));
  folders.push(dir);
  const shim = join(dir, "runtime-fake.js");
  const fake = pathToFileURL(join(import.meta.dirname, "runtime-fake.ts")).href;
  writeFileSync(
    shim,
    `import { runFakeRuntime } from ${JSON.stringify(fake)};\nrunFakeRuntime();\n`,
  );
  const record = join(dir, "record.jsonl");
  const launch: CopilotLaunch = {
    runtimePath: shim,
    home: prepareCopilotHome(copilotHome(join(dir, "data"))),
    inheritedEnv: {
      PATH: process.env["PATH"],
      HOME: dir,
      ...PERSON_ENV,
      FAKE_COPILOT_RECORD: record,
      ...extraEnv,
    },
    cwd: dir,
  };
  const recorded = (): ReadonlyArray<Json> =>
    (existsSync(record) ? readFileSync(record, "utf8") : "")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as Json);
  const startOrNone = () => recorded().find((entry) => entry["kind"] === "start");
  starts.push(startOrNone);
  const start = () => startOrNone()!;
  const pings = () =>
    recorded().filter((entry) => entry["kind"] === "request" && entry["method"] === "ping").length;
  return { launch, start, pings };
};

const gone = (pid: number) =>
  vi.waitFor(() => expect(running(pid)).toBe(false), { timeout: 5_000 });

describe("Gram's own Copilot runtime", () => {
  it("runs as a stdio child in Gram's home, with none of the person's credentials or settings", async () => {
    const fake = fakeLaunch();
    await Effect.runPromise(Effect.scoped(startCopilotRuntime(fake.launch, QUICK)));
    const start = fake.start();
    expect(start["args"]).toEqual(expect.arrayContaining(["--headless", "--stdio"]));
    expect(start["args"]).not.toContain("--port");
    const env = start["env"] as ReadonlyArray<string>;
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "COPILOT_GITHUB_TOKEN",
      "GITHUB_COPILOT_API_TOKEN",
      "COPILOT_API_URL",
      "COPILOT_CONNECTION_TOKEN",
    ])
      expect(env).not.toContain(name);
    expect(start["copilotHome"]).toBe(fake.launch.home.root);
    expect(start["ghConfigDir"]).toBe(fake.launch.home.ghConfig);
    expect(start["keytarOff"]).toBe("1");
  });

  it("stops the runtime when its scope closes", async () => {
    const fake = fakeLaunch();
    await Effect.runPromise(Effect.scoped(startCopilotRuntime(fake.launch, QUICK)));
    await gone(fake.start()["pid"] as number);
  });

  it("refuses a runtime that isn't the pinned version, and stops it", async () => {
    const fake = fakeLaunch({ FAKE_COPILOT_VERSION: "9.9.9" });
    const exit = await Effect.runPromiseExit(
      Effect.scoped(startCopilotRuntime(fake.launch, QUICK)),
    );
    expect(exit).toEqual(
      Exit.fail(
        new CopilotUnavailable({
          message: "Copilot's runtime is 9.9.9, not the 1.0.123 Gram is pinned to.",
        }),
      ),
    );
    await gone(fake.start()["pid"] as number);
  });
});

const lostWhen = (stop: (pid: number) => void) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fake = fakeLaunch();
      const runtime = yield* startCopilotRuntime(fake.launch, QUICK);
      const watching = yield* Effect.forkScoped(runtime.lost);
      yield* Effect.promise(() =>
        vi.waitFor(() => expect(fake.pings()).toBeGreaterThanOrEqual(3), { timeout: 5_000 }),
      );
      expect(watching.pollUnsafe()).toBeUndefined();
      const pid = fake.start()["pid"] as number;
      stop(pid);
      const exit = yield* Fiber.await(watching);
      return { exit, pid };
    }),
  );

describe.skipIf(process.platform === "win32")("noticing a runtime Gram holds has stopped", () => {
  it("fails once it crashes", async () => {
    const { exit, pid } = await Effect.runPromise(
      lostWhen((child) => process.kill(child, "SIGKILL")),
    );
    expect(Exit.isFailure(exit) && exit.cause.toString()).toMatch(/CopilotRuntimeLost/);
    await gone(pid);
  });

  it("fails once it hangs, and the scope then kills it", async () => {
    const { exit, pid } = await Effect.runPromise(
      lostWhen((child) => process.kill(child, "SIGSTOP")),
    );
    expect(exit).toEqual(
      Exit.fail(
        new CopilotRuntimeLost({ message: "Copilot's runtime stopped answering for 0.3 s." }),
      ),
    );
    await gone(pid);
  });
});

describe("the pinned runtime", () => {
  it("comes from the SDK's own platform package, never a copilot on the PATH", () => {
    const found = bundledCopilotRuntime();
    expect(found).toEqual({
      path: expect.stringMatching(
        /@microsoft[\\/]copilot-sdk-[a-z0-9]+-[a-z0-9]+[\\/]prebuilds[\\/]/,
      ),
    });
    expect(bundledCopilotRuntime("plan9", "mips")).toEqual({
      missing: "Copilot has no runtime for plan9-mips.",
    });
  });
});
