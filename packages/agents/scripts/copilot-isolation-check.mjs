// The owner's check that Gram's own Copilot runtime finds none of their sign-ins: run as Gram runs
// it, with their real HOME and environment (GH_TOKEN and the like included), Gram's own Copilot
// home, an empty `gh` config and the keychain off, it must say it isn't signed in. It never signs
// in, reads no credential and prints no token: only whether the runtime found a sign-in and from
// where, the names of the variables Gram held back, and whether ~/.copilot's folder changed. Run
// it from the repo root in your usual shell: `node packages/agents/scripts/copilot-isolation-check.mjs`.
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";

import {
  bundledCopilotRuntime,
  copilotHome,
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
const launch = {
  runtimePath: runtime.path,
  home: prepareCopilotHome(copilotHome(join(scratch, "data"))),
  inheritedEnv: process.env,
  cwd: scratch,
};

try {
  const found = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { client } = yield* startCopilotRuntime(launch);
        const status = yield* Effect.promise(() => client.getStatus());
        const auth = yield* Effect.promise(() => client.getAuthStatus());
        return { runtime: status.version, signedIn: auth.isAuthenticated, source: auth.authType };
      }),
    ),
  );
  const summary = {
    ...found,
    yourCopilotFolder: before === undefined ? "none" : "present",
    yourCopilotFolderUntouched: changedAt() === before,
    heldBackFromYourEnvironment: Object.keys(process.env).filter(isWithheldFromCopilot).toSorted(),
    verdict: found.signedIn ? "FAIL: the runtime found a sign-in" : "PASS: no sign-in found",
  };
  console.log("\nPaste everything between the lines back to the thread:\n-----");
  console.log(JSON.stringify(summary, null, 2));
  console.log("-----");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
