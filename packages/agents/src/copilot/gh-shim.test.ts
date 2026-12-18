import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { fakeLaunch, QUICK } from "./fake-launch.testing.ts";
import {
  COPILOT_GH_REFUSAL,
  COPILOT_GH_SHIM,
  copilotShimFile,
  copilotShimProblem,
} from "./gh-shim.ts";
import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";
import { startCopilotRuntime } from "./owned-runtime.ts";
import {
  bundledCopilotRuntime,
  copilotHome,
  copilotRuntimeEnv,
  type CopilotHome,
} from "./runtime.ts";

let base = "";
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const ANSWER = "persons-gh-answered";

/** A person's `gh` that would hand over a token, and notes every call in `calls.log`. */
const personsGh = () => {
  base = mkdtempSync(join(tmpdir(), "gram-gh-shim-"));
  const bin = join(base, "persons-bin");
  const log = join(base, "calls.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> '${log}'\necho ${ANSWER}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const home = prepareCopilotHome(copilotHome(join(base, "data")));
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const path = copilotRuntimeEnv({ PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin` }, home)[
    "PATH"
  ]!;
  return { bin, home, calls, path };
};

const runGh = (path: string, args: ReadonlyArray<string>) => {
  try {
    const out = execFileSync("gh", args, {
      env: { PATH: path },
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { out, err: "", code: 0 };
  } catch (error) {
    const failed = error as { status: number | null; stdout: string; stderr: string };
    return { out: failed.stdout, err: failed.stderr.trim(), code: failed.status };
  }
};

const modeOf = (path: string) => lstatSync(path).mode & 0o777;

describe.skipIf(process.platform === "win32")("Gram's gh, first on the runtime's PATH", () => {
  it("refuses every call in one plain sentence, and never runs the person's gh", () => {
    const { path, calls } = personsGh();
    for (const args of [
      ["auth", "token", "--hostname", "github.com"],
      ["auth", "git-credential", "get"],
      ["pr", "view", "--json", "number"],
      ["api", "http://api.github.com/user"],
      ["-x", "pr", "tks"],
      ["help", "tokx"],
      ["--version"],
      [],
    ])
      expect({ args, ...runGh(path, args) }).toEqual({
        args,
        out: "",
        err: COPILOT_GH_REFUSAL,
        code: 1,
      });
    expect(calls()).toEqual([]);
  });

  it.each([
    ["the file can't be run", (home: CopilotHome) => chmodSync(copilotShimFile(home), 0o600)],
    ["others can write the file", (home: CopilotHome) => chmodSync(copilotShimFile(home), 0o777)],
    ["others can open its folder", (home: CopilotHome) => chmodSync(home.ghShim, 0o755)],
    ["nobody can open its folder", (home: CopilotHome) => chmodSync(home.ghShim, 0o600)],
  ])("names a gh whose mode changed (%s), and puts it back on the next start", (_, change) => {
    const { home } = personsGh();
    change(home);
    expect(copilotHomeProblem(home)).toContain(home.ghShim);
    prepareCopilotHome(home);
    expect(modeOf(home.ghShim)).toBe(0o700);
    expect(modeOf(copilotShimFile(home))).toBe(0o700);
    expect(copilotHomeProblem(home)).toBeUndefined();
  });

  it("counts a gh that isn't first on the runtime's PATH as a problem", () => {
    const { home, bin } = personsGh();
    expect(copilotShimProblem(home, [bin, home.ghShim].join(delimiter))).toContain("first");
    expect(copilotShimProblem(home, [home.ghShim, bin].join(delimiter))).toBeUndefined();
  });

  it("names a gh that is a hard link to a file elsewhere, and puts its own in its place", () => {
    const { home } = personsGh();
    const outside = join(base, "outside-gh");
    writeFileSync(outside, COPILOT_GH_SHIM, { mode: 0o700 });
    rmSync(copilotShimFile(home));
    linkSync(outside, copilotShimFile(home));
    expect(copilotHomeProblem(home)).toContain(copilotShimFile(home));
    prepareCopilotHome(home);
    expect(copilotHomeProblem(home)).toBeUndefined();
    writeFileSync(outside, "#!/bin/sh\nexec persons-gh\n");
    expect(readFileSync(copilotShimFile(home), "utf8")).toBe(COPILOT_GH_SHIM);
  });

  it("refuses a home whose gh Gram didn't write, and writes its own again on the next start", () => {
    const { home } = personsGh();
    writeFileSync(copilotShimFile(home), "#!/bin/sh\nexec /usr/bin/false\n");
    expect(copilotHomeProblem(home)).toContain(copilotShimFile(home));
    prepareCopilotHome(home);
    expect(copilotHomeProblem(home)).toBeUndefined();
  });

  it("starts no runtime when Gram's gh can't be put back, and says why", async () => {
    const fake = fakeLaunch();
    rmSync(copilotShimFile(fake.launch.home));
    mkdirSync(copilotShimFile(fake.launch.home));
    const exit = await Effect.runPromiseExit(
      Effect.scoped(startCopilotRuntime({ ...fake.launch, cwd: fake.dir }, QUICK)),
    );
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(copilotShimFile(fake.launch.home));
    expect(existsSync(join(fake.dir, "record.jsonl"))).toBe(false);
  });

  it("names a data folder whose path holds the PATH separator, where its gh can't come first", () => {
    base = mkdtempSync(join(tmpdir(), "gram-gh-shim-"));
    const home = prepareCopilotHome(copilotHome(join(base, `da${delimiter}ta`)));
    expect(copilotHomeProblem(home)).toContain(delimiter);
  });

  it("starts no runtime on Windows, where Gram has no gh of its own yet", async () => {
    const fake = fakeLaunch();
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(startCopilotRuntime({ ...fake.launch, cwd: fake.dir }, QUICK)),
      );
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain("Windows");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    expect(existsSync(join(fake.dir, "record.jsonl"))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32" || !("path" in bundledCopilotRuntime()))(
  "the pinned runtime",
  () => {
    it("never asks the person's gh for its token, even after Gram's gh lost its execute bit", async () => {
      const { bin, home, calls } = personsGh();
      chmodSync(copilotShimFile(home), 0o600);
      const runtime = bundledCopilotRuntime();
      const auth = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* startCopilotRuntime({
              runtimePath: "path" in runtime ? runtime.path : "",
              home,
              inheritedEnv: { PATH: `${bin}${delimiter}/usr/bin${delimiter}/bin`, HOME: base },
              cwd: base,
            });
            return yield* Effect.promise(() => client.getAuthStatus());
          }),
        ),
      );
      expect(auth.authType).not.toBe("gh-cli");
      expect(calls()).toEqual([]);
      expect(modeOf(copilotShimFile(home))).toBe(0o700);
    });
  },
);
