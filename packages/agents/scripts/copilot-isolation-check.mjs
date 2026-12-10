// The owner's check that Gram's own Copilot runtime finds none of their sign-ins: run as Gram runs
// it, with their real HOME and environment (GH_TOKEN and the like included), Gram's own Copilot
// home, an empty `gh` config and the keychain off, it must say it isn't signed in. It never signs
// in, reads no credential and prints no token: only whether the runtime found a sign-in and from
// where, the names of the variables Gram held back, and whether ~/.copilot's folder changed. When
// it finds one, it runs once more with a `gh` of its own first on PATH, which notes how it was
// called and answers nothing, to tell whether the runtime reached the login through `gh`. Run
// it from the repo root in your usual shell: `node packages/agents/scripts/copilot-isolation-check.mjs`.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";

import {
  bundledCopilotRuntime,
  copilotHome,
  copilotRuntimeEnv,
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
  );

const shadowingGh = async () => {
  const bin = join(scratch, "gh-shadow");
  const log = join(scratch, "gh-calls.log");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "gh"),
    `#!/bin/sh\nprintf '%s|%s\\n' "$*" "\${GH_CONFIG_DIR:-}" >> '${log}'\nexit 1\n`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  const found = await askRuntime({
    ...process.env,
    PATH: [bin, process.env["PATH"] ?? ""].join(delimiter),
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return {
    signedIn: found.signedIn,
    source: found.source,
    ghCalled: calls.map((line) => line.split("|")[0]),
    ghGivenGramsEmptyConfig: calls.every((line) => line.split("|")[1] === home.ghConfig),
  };
};

const mechanism = (found, shadowed) => {
  if (!found.signedIn) return "none: no sign-in found";
  if (shadowed === undefined) return "unknown: the second run isn't possible on Windows";
  if (!shadowed.signedIn && shadowed.ghCalled.length > 0)
    return "gh on PATH: the runtime ran gh, which found your login although Gram gave it an empty GH_CONFIG_DIR";
  if (shadowed.signedIn && shadowed.ghCalled.length === 0)
    return "not gh on PATH: the runtime found the sign-in some other way";
  return "mixed: see ghShadowed";
};

try {
  const found = await askRuntime(process.env);
  const shadowed = found.signedIn && process.platform !== "win32" ? await shadowingGh() : undefined;
  const summary = {
    ...found,
    ghFirstOnPath: firstOnPath(process.platform === "win32" ? "gh.exe" : "gh") ?? "none",
    gramsGhFirstForTheRuntime: (copilotRuntimeEnv(process.env, home)["PATH"] ?? "").startsWith(
      home.ghShim,
    ),
    yourCopilotFolder: before === undefined ? "none" : "present",
    yourCopilotFolderUntouched: changedAt() === before,
    heldBackFromYourEnvironment: Object.keys(process.env).filter(isWithheldFromCopilot).toSorted(),
    ...(shadowed === undefined ? {} : { ghShadowed: shadowed }),
    mechanism: mechanism(found, shadowed),
    verdict: found.signedIn ? "FAIL: the runtime found a sign-in" : "PASS: no sign-in found",
  };
  console.log("\nPaste everything between the lines back to the thread:\n-----");
  console.log(JSON.stringify(summary, null, 2));
  console.log("-----");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
