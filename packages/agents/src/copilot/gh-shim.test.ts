import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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
import { copilotShimFile, copilotShimProblem } from "./gh-shim.ts";
import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";
import { startCopilotRuntime } from "./owned-runtime.ts";
import { bundledCopilotRuntime, copilotHome, copilotRuntimeEnv } from "./runtime.ts";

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
    const out = execFileSync("gh", args, { env: { PATH: path }, encoding: "utf8", timeout: 5_000 });
    return { out, code: 0 };
  } catch (error) {
    return { out: "", code: (error as { status: number | null }).status };
  }
};

const modeOf = (path: string) => lstatSync(path).mode & 0o777;

describe.skipIf(process.platform === "win32")("Gram's gh, first on the runtime's PATH", () => {
  it("refuses gh auth however it is spelled, and whatever else can hand out the token", () => {
    const { path, calls } = personsGh();
    for (const args of [
      ["auth", "token", "--hostname", "github.com"],
      ["auth", "--hostname", "github.com", "token"],
      ["auth", "--hostname=github.com", "token"],
      ["--hostname=github.com", "auth", "token"],
      ["auth", "git-credential", "get"],
      ["auth", "status", "-at"],
      ["auth", "status", "--show-token=true"],
      ["config", "get", "-h", "github.com", "oauth_token"],
      ["alias", "set", "tk", "auth token"],
      ["tk"],
      ["extension", "exec", "some-ext"],
      ["copilot"],
      ["help", "auth"],
    ])
      expect({ args, ...runGh(path, args) }).toEqual({ args, out: "", code: 1 });
    expect(calls()).toEqual([]);
  });

  it("passes gh's own commands to the person's gh, as they were given", () => {
    const { path, calls } = personsGh();
    for (const args of [["pr", "view", "12"], ["api", "user"], ["co", "12"], ["--version"]])
      expect(runGh(path, args).out).toContain(ANSWER);
    expect(calls()).toEqual(["pr view 12", "api user", "co 12", "--version"]);
  });

  it("passes a call on past another Gram's gh, rather than round and round", () => {
    const { bin, home: inner, calls } = personsGh();
    const outer = prepareCopilotHome(copilotHome(join(base, "outer")));
    const path = [inner.ghShim, outer.ghShim, bin, "/usr/bin", "/bin"].join(delimiter);
    expect(runGh(path, ["pr", "view", "1"]).out).toContain(ANSWER);
    expect(calls()).toEqual(["pr view 1"]);
  });

  it("names a gh that can't be run, and writes it back runnable on the next start", () => {
    const { home } = personsGh();
    chmodSync(copilotShimFile(home), 0o600);
    expect(copilotHomeProblem(home)).toContain(copilotShimFile(home));
    prepareCopilotHome(home);
    expect(modeOf(copilotShimFile(home))).toBe(0o700);
    expect(copilotHomeProblem(home)).toBeUndefined();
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

  it("isn't first on a PATH Gram didn't build, and that counts as a problem", () => {
    const { home, bin } = personsGh();
    expect(copilotShimProblem(home, [bin, home.ghShim].join(delimiter))).toContain("first");
  });
});

it("starts no runtime on Windows, where Gram has no gh of its own yet", () => {
  const home = copilotHome(join(tmpdir(), "gram-no-such-home"));
  expect(copilotShimProblem(home, undefined, "win32")).toContain("Windows");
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
