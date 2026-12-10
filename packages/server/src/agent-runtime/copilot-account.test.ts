import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  copilotHome,
  prepareCopilotHome,
  readCopilotSignIn,
  writeCopilotSignIn,
  type CopilotLauncher,
} from "@gram/agents/copilot";
import type { CopilotAccount, CopilotSignInPhase } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { afterEach, describe, expect, it } from "vitest";

import { makeCopilotAccounts, type CopilotAccountsShape } from "./copilot-account.ts";

const fakeRuntime = join(
  dirname(fileURLToPath(import.meta.resolve("@gram/agents/copilot"))),
  "runtime-fake.ts",
);

const folders: Array<string> = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const QUICK = { pingEveryMs: 50, pingTimeoutMs: 1_000, stopGraceMs: 500, callTimeoutMs: 2_000 };

/** A Gram data folder whose Copilot runtime is the fake one, installed or not yet. */
const world = (env: Record<string, string> = {}, installed = true) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-copilot-account-"));
  folders.push(dir);
  const shim = join(dir, "runtime-fake.js");
  writeFileSync(
    shim,
    `import { runFakeRuntime } from ${JSON.stringify(pathToFileURL(fakeRuntime).href)};\nrunFakeRuntime();\n`,
  );
  const home = prepareCopilotHome(copilotHome(join(dir, "data")));
  let present = installed;
  const installs: Array<number> = [];
  const launcher: CopilotLauncher = {
    home,
    runtimePath: Effect.sync(() => (present ? shim : undefined)),
    inheritedEnv: Effect.succeed({
      PATH: process.env["PATH"],
      HOME: dir,
      GH_TOKEN: "synthetic-gh-token",
      FAKE_COPILOT_AUTH: "home",
      ...env,
    }),
  };
  const install = Effect.sync(() => {
    installs.push(Date.now());
    present = true;
  });
  return { dir, home, launcher, install, installs };
};

const accountsOf = (
  { launcher, install }: ReturnType<typeof world>,
  platformSupported = true,
): Effect.Effect<CopilotAccountsShape, never, Scope.Scope> =>
  makeCopilotAccounts({ launcher, install, platformSupported, now: Date.now, timing: QUICK });

const until = (accounts: CopilotAccountsShape, state: CopilotSignInPhase["state"]) =>
  accounts.watch.pipe(
    Stream.filter((account: CopilotAccount) => account.phase.state === state),
    Stream.runHead,
    Effect.timeout(10_000),
    Effect.flatMap(Effect.fromOption),
  );

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("Copilot's sign-in in Gram", () => {
  it("signs in with the device code once the person allows the file, and notes who", async () => {
    const at = world();
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        const code = yield* until(accounts, "consent");
        expect(code.credentialFile).toBe(at.home.credentialFile);
        yield* accounts.consent(true);
        return yield* until(accounts, "signedIn");
      }),
    );
    expect(account.phase).toMatchObject({ state: "signedIn", login: "octo-test" });
    expect(existsSync(at.home.credentialFile)).toBe(true);
    expect(readCopilotSignIn(at.home)?.login).toBe("octo-test");
  });

  it("shows the code and the github.com page while the person enters it", async () => {
    const at = world({ FAKE_COPILOT_HANG: "account.deviceCodeLogin.advance" });
    const shown = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        const code = yield* until(accounts, "code");
        const cancelled = yield* accounts.cancel;
        return { code: code.phase, cancelled: cancelled.phase };
      }),
    );
    expect(shown.code).toMatchObject({
      state: "code",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
    });
    expect(shown.cancelled).toEqual({ state: "signedOut" });
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("keeps nothing when the person won't have the sign-in in a file", async () => {
    const at = world();
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        yield* until(accounts, "consent");
        yield* accounts.consent(false);
        return yield* until(accounts, "signedOut");
      }),
    );
    expect(account.error).toBeDefined();
    expect(existsSync(at.home.credentialFile)).toBe(false);
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("downloads the runtime only on the person's yes", async () => {
    const at = world({}, false);
    const outcome = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        expect((yield* accounts.get).runtime).toBe("download");
        const refused = yield* Effect.flip(accounts.signIn(false));
        expect(at.installs).toHaveLength(0);
        yield* accounts.signIn(true);
        yield* until(accounts, "consent");
        return refused;
      }),
    );
    expect(outcome.reason).toBe("needs-download");
    expect(at.installs).toHaveLength(1);
  });

  it("refuses on a computer Gram has no runtime for", async () => {
    const at = world({}, false);
    const refused = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at, false);
        return yield* Effect.flip(accounts.signIn(true));
      }),
    );
    expect(refused.reason).toBe("unsupported");
    expect(at.installs).toHaveLength(0);
  });

  it("signs out on the runtime, which deletes the sign-in, and forgets it", async () => {
    const at = world();
    writeFileSync(at.home.credentialFile, "{}");
    writeCopilotSignIn(at.home, { login: "octo-test", host: "github.com", at: 1 });
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        expect((yield* accounts.get).phase).toMatchObject({ state: "signedIn" });
        return yield* accounts.signOut;
      }),
    );
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(account.error).toBeUndefined();
    expect(existsSync(at.home.credentialFile)).toBe(false);
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("deletes the sign-in's file itself when there is no runtime to sign out on", async () => {
    const at = world({}, false);
    writeFileSync(at.home.credentialFile, "{}");
    writeCopilotSignIn(at.home, { login: "octo-test", host: "github.com", at: 1 });
    const account = await run(Effect.flatMap(accountsOf(at), (accounts) => accounts.signOut));
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(existsSync(at.home.credentialFile)).toBe(false);
  });
});
