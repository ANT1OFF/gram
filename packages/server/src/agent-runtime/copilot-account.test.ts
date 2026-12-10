import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  copilotHome,
  copilotHomeProblem,
  makeCopilotHost,
  prepareCopilotHome,
  readCopilotSignIn,
  writeCopilotSignIn,
  type CopilotLauncher,
} from "@gram/agents/copilot";
import {
  AgentUnavailable,
  MessageId,
  ThreadId,
  type CopilotAccount,
  type CopilotSignInPhase,
} from "@gram/contracts";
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
    runtimePath: Effect.suspend(() => {
      const problem = copilotHomeProblem(home);
      return problem === undefined
        ? Effect.succeed(present ? shim : undefined)
        : Effect.fail(new AgentUnavailable({ agent: "copilot", message: problem }));
    }),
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
  return { dir, home, shim, launcher, install, installs };
};

/** A sign-in Gram noted, with the runtime's credential file beside it. */
const signedIn = (at: ReturnType<typeof world>) => {
  writeFileSync(at.home.credentialFile, JSON.stringify({ fake: true }));
  writeCopilotSignIn(at.home, { login: "octo-test", host: "github.com", at: 1 });
};

const credentialLeft = (at: ReturnType<typeof world>) => existsSync(at.home.credentialFile);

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

  it("leaves no credential when the sign-in is cancelled after the person allowed the file", async () => {
    const at = world({ FAKE_COPILOT_HANG: "auth.getStatus" });
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        yield* until(accounts, "consent");
        yield* accounts.consent(true);
        yield* Effect.promise(async () => {
          while (!credentialLeft(at)) await new Promise((wake) => setImmediate(wake));
        });
        return yield* accounts.cancel;
      }),
    );
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(credentialLeft(at)).toBe(false);
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("leaves no credential when the runtime doesn't confirm the sign-in it stored", async () => {
    const at = world({ FAKE_COPILOT_AUTH: "gh-cli" });
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        yield* until(accounts, "consent");
        yield* accounts.consent(true);
        return yield* until(accounts, "signedOut");
      }),
    );
    expect(account.error).toBeDefined();
    expect(credentialLeft(at)).toBe(false);
  });

  it("refuses, and removes, a sign-in the runtime stored without asking about the file", async () => {
    const at = world({ FAKE_COPILOT_NO_CONSENT: "1" });
    const account = await run(
      Effect.gen(function* () {
        const accounts = yield* accountsOf(at);
        yield* accounts.signIn(false);
        yield* until(accounts, "code");
        return yield* until(accounts, "signedOut");
      }),
    );
    expect(account.error).toBeDefined();
    expect(credentialLeft(at)).toBe(false);
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("removes a credential it finds with no sign-in noted, as after a crash mid sign-in", async () => {
    const at = world();
    writeFileSync(at.home.credentialFile, "{}");
    const account = await run(Effect.flatMap(accountsOf(at), (accounts) => accounts.get));
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(credentialLeft(at)).toBe(false);
  });

  it("removes the credential on sign-out even when the runtime's own sign-out keeps it", async () => {
    const at = world({ FAKE_COPILOT_LOGOUT_KEEPS: "1" });
    signedIn(at);
    const account = await run(Effect.flatMap(accountsOf(at), (accounts) => accounts.signOut));
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(account.error).toBeUndefined();
    expect(credentialLeft(at)).toBe(false);
    expect(readCopilotSignIn(at.home)).toBeUndefined();
  });

  it("removes the credential when Copilot's home won't let a runtime start", async () => {
    const at = world();
    signedIn(at);
    writeFileSync(join(at.home.root, "mcp-config.json"), "{}");
    const account = await run(Effect.flatMap(accountsOf(at), (accounts) => accounts.signOut));
    expect(account.phase).toEqual({ state: "signedOut" });
    expect(credentialLeft(at)).toBe(false);
  });

  it("ends a live session on sign-out, so its runtime can't write the sign-in back", async () => {
    const at = world({ FAKE_COPILOT_PERSIST_ON_EXIT: "1" });
    signedIn(at);
    const work = join(at.dir, "work");
    await run(
      Effect.gen(function* () {
        const host = makeCopilotHost({
          runtimePath: Effect.succeed(at.shim),
          home: at.home,
          inheritedEnv: at.launcher.inheritedEnv,
          workDir: at.home.root,
          newMessageId: () => MessageId.make("live-session"),
          timing: QUICK,
        });
        yield* Effect.sync(() => mkdirSync(work));
        yield* host.open({ threadId: ThreadId.make("t-live"), cwd: work });
        const accounts = yield* accountsOf(at);
        const out = yield* accounts.signOut;
        expect(out.error).toBeUndefined();
        expect(credentialLeft(at)).toBe(false);
      }),
    );
    expect(credentialLeft(at)).toBe(false);
  });

  it("opens no session on a credential Gram has no note of", async () => {
    const at = world();
    writeFileSync(at.home.credentialFile, "{}");
    const host = makeCopilotHost({
      runtimePath: Effect.succeed(at.shim),
      home: at.home,
      inheritedEnv: at.launcher.inheritedEnv,
      workDir: at.home.root,
      newMessageId: () => MessageId.make("unnoted"),
      timing: QUICK,
    });
    const refused = await run(
      Effect.flip(host.open({ threadId: ThreadId.make("t-unnoted"), cwd: at.dir })),
    );
    expect(refused.reason).toBe("not-logged-in");
  });
});
