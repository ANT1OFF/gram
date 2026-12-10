// The owner's check that Gram's own Copilot runtime finds none of their sign-ins: run as Gram runs
// it, with their real HOME and environment (GH_TOKEN and the like included), Gram's own Copilot
// home, an empty `gh` config and the keychain off, it must say it isn't signed in. It never signs
// in, reads no credential and prints no token: only whether the runtime found a sign-in and from
// where, the names of the variables Gram held back, whether ~/.copilot's folder changed, and
// whether Gram's own `gh` (which refuses every call, so the runtime can't reach your GitHub CLI
// login through it) is in place, runnable and first on the runtime's PATH. Run it from the repo root in your usual shell:
// `node packages/agents/scripts/copilot-isolation-check.mjs`.
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";

import {
  bundledCopilotRuntime,
  copilotHome,
  copilotRuntimeEnv,
  copilotShimProblem,
  isWithheldFromCopilot,
  prepareCopilotHome,
  startCopilotRuntime,
} from "../src/copilot/index.ts";

const realHome = userInfo().homedir;
if (process.env["HOME"] !== realHome) {
  console.log("Run this in your usual shell, with your own HOME: that is what it checks.");
  process.exit(2);
}
const runtime = bundledCopilotRuntime();
if ("missing" in runtime) {
  console.log(runtime.missing);
  process.exit(2);
}

const ownFolder = join(realHome, ".copilot");
const changedAt = () => (existsSync(ownFolder) ? statSync(ownFolder).mtimeMs : undefined);
const before = changedAt();
const scratch = mkdtempSync(join(tmpdir(), "gram-copilot-isolation-"));
const home = prepareCopilotHome(copilotHome(join(scratch, "data")));

const firstOnPath = (name) =>
  (process.env["PATH"] ?? "")
    .split(delimiter)
    .map((dir) => join(dir, name))
    .find((path) => existsSync(path));

const askRuntime = (inheritedEnv) =>
  Effect.runPromise(
    Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          const { client } = yield* startCopilotRuntime({
            runtimePath: runtime.path,
            home,
            inheritedEnv,
            cwd: scratch,
          });
          const status = yield* Effect.promise(() => client.getStatus());
          const auth = yield* Effect.promise(() => client.getAuthStatus());
          return { runtime: status.version, signedIn: auth.isAuthenticated, source: auth.authType };
        }),
      ),
    ),
  );

const MECHANISM = {
  "gh-cli": "your GitHub CLI login, through gh on PATH",
  env: "a token in your environment",
  user: "a stored Copilot sign-in outside Gram's (the check's own home holds none)",
};

const mechanism = (found, gramsGh) =>
  !found.signedIn
    ? "none: no sign-in found"
    : `${MECHANISM[found.source] ?? `the runtime's "${found.source}" sign-in`}; Gram's gh: ${gramsGh}`;

try {
  const gramsGh =
    copilotShimProblem(home, copilotRuntimeEnv(process.env, home)["PATH"]) ??
    "in place, runnable and first on the runtime's PATH";
  const asked = await askRuntime(process.env);
  if (asked._tag === "Failure") {
    console.log("\nPaste everything between the lines back to the thread:\n-----");
    console.log(JSON.stringify({ gramsGh, verdict: `NOT RUN: ${asked.failure.message}` }, null, 2));
    console.log("-----");
    process.exitCode = 2;
  }
  const found = asked._tag === "Success" ? asked.success : undefined;
  if (found !== undefined) {
    const firstGh = firstOnPath(process.platform === "win32" ? "gh.exe" : "gh");
    const summary = {
      ...found,
      yourGhFirstOnPath: firstGh === undefined ? "none" : firstGh.replace(realHome, "~"),
      gramsGh,
      yourCopilotFolder: before === undefined ? "none" : "present",
      yourCopilotFolderUntouched: changedAt() === before,
      heldBackFromYourEnvironment: Object.keys(process.env)
        .filter(isWithheldFromCopilot)
        .toSorted(),
      mechanism: mechanism(found, gramsGh),
      verdict: found.signedIn ? "FAIL: the runtime found a sign-in" : "PASS: no sign-in found",
    };
    console.log("\nPaste everything between the lines back to the thread:\n-----");
    console.log(JSON.stringify(summary, null, 2));
    console.log("-----");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
