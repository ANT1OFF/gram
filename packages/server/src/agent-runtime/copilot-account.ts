import { homedir } from "node:os";
import {
  advanceCopilotSignIn,
  beginCopilotSignIn,
  cancelCopilotSignIn,
  copilotCredentialPresent,
  copilotDeviceIdFile,
  COPILOT_RUNTIME_TIMING,
  forgetCopilotSignIn,
  makeCopilotLauncher,
  readCopilotSignIn,
  removeCopilotCredential,
  removeCopilotUserCache,
  signOutCopilot,
  startCopilotForAccount,
  stopCopilotRuntimesIn,
  writeCopilotSignIn,
  type CopilotLauncher,
  type CopilotRuntimeTiming,
  type CopilotSignInStep,
} from "@gram/agents/copilot";
import {
  AgentUnavailable,
  CopilotSignInRefused,
  type CopilotAccount,
  type CopilotRuntimeReadiness,
  type CopilotSignInPhase,
} from "@gram/contracts";
import { Proc } from "@gram/git";
import type { CopilotClient } from "@microsoft/copilot-sdk";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { ServerConfig } from "../config.ts";
import {
  copilotNpmDownloader,
  copilotPlatform,
  ensureCopilotRuntime,
  leaseInstalledCopilotRuntime,
  smokeCopilotRuntime,
} from "./copilot-runtime.ts";
import { makeRuntimeStore, runtimeRoot, type RuntimeStore } from "./store.ts";

/** Copilot's sign-in in Gram: its state, and the person's acts on it. */
export interface CopilotAccountsShape {
  readonly get: Effect.Effect<CopilotAccount>;
  readonly watch: Stream.Stream<CopilotAccount>;
  /**
   * Starts a device-code sign-in. Where Gram has no runtime yet it fetches one first, only with
   * `download` (the person's yes to what the download is), else refuses `needs-download`.
   */
  readonly signIn: (download: boolean) => Effect.Effect<CopilotAccount, CopilotSignInRefused>;
  /** The person's answer to keeping the sign-in in a plain-text file in Gram's Copilot home. */
  readonly consent: (allow: boolean) => Effect.Effect<CopilotAccount, CopilotSignInRefused>;
  readonly cancel: Effect.Effect<CopilotAccount>;
  /**
   * Ends every Copilot runtime in Gram's home (live sessions included), signs out on a runtime of
   * its own where one starts, then deletes the credential file and checks it is gone.
   */
  readonly signOut: Effect.Effect<CopilotAccount, CopilotSignInRefused>;
}

/**
 * Whether Gram runs Copilot on this machine: a pinned runtime for it, and not Windows, where Gram
 * has no `gh` of its own yet to keep the person's GitHub CLI sign-in from the runtime.
 */
export const copilotRunsOn = (os: NodeJS.Platform, runtimePlatform: string | undefined): boolean =>
  runtimePlatform !== undefined && os !== "win32";

export class CopilotAccounts extends Context.Service<CopilotAccounts, CopilotAccountsShape>()(
  "@gram/server/CopilotAccounts",
) {
  static readonly layer: Layer.Layer<CopilotAccounts, never, ServerConfig | Proc> = Layer.effect(
    CopilotAccounts,
  )(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const proc = yield* Proc;
      const store = makeRuntimeStore(runtimeRoot(config.dataDir), "copilot");
      const platform = copilotPlatform();
      const launcher = yield* makeCopilotLauncher({
        dataDir: config.dataDir,
        managedRuntime: copilotManagedRuntime(store),
      });
      const runtimeEnv = yield* launcher.inheritedEnv;
      return yield* makeCopilotAccounts({
        launcher,
        install: ensureCopilotRuntime({
          store,
          downloader: copilotNpmDownloader(proc),
          smoke: smokeCopilotRuntime,
          platform,
          now: Date.now,
        }).pipe(Effect.asVoid),
        platformSupported: copilotRunsOn(process.platform, platform),
        deviceIdFile: copilotDeviceIdFile(
          homedir(),
          process.platform,
          runtimeEnv["XDG_CACHE_HOME"],
        ),
        now: Date.now,
      });
    }),
  );
}

/** Gram's installed runtime held for the scope, as sessions and the sign-in take it. */
export const copilotManagedRuntime = (
  store: RuntimeStore,
): Effect.Effect<string | undefined, AgentUnavailable, Scope.Scope> =>
  leaseInstalledCopilotRuntime(store).pipe(
    Effect.mapError(
      (error) =>
        new AgentUnavailable({
          agent: "copilot",
          reason: "startup-failed",
          message: error.message,
        }),
    ),
  );

export interface CopilotAccountsDeps {
  readonly launcher: CopilotLauncher;
  /** Fetches and verifies the pinned runtime into Gram's store (`ensureCopilotRuntime`). */
  readonly install: Effect.Effect<void, { readonly message: string }>;
  readonly platformSupported: boolean;
  /** `copilotDeviceIdFile` for the person's home. */
  readonly deviceIdFile?: string | undefined;
  readonly now: () => number;
  readonly timing?: CopilotRuntimeTiming;
}

class SignInFailed extends Data.TaggedError("SignInFailed")<{ readonly message: string }> {}

const CALL_TIMEOUT_MS = 120_000;
const CONSENT_WAIT_MS = 15 * 60_000;
const CODE_GRACE_MS = 60_000;

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

const call = <T>(what: string, run: () => Promise<T>, timeoutMs = CALL_TIMEOUT_MS) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => new SignInFailed({ message: `${what}: ${describe(error)}` }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(new SignInFailed({ message: `${what}: Copilot's runtime stopped answering.` })),
    }),
  );

const DECLINED =
  "Copilot keeps its sign-in in Gram only in a file, so without your yes it wasn't kept.";
const problemOf = <E>(effect: Effect.Effect<unknown, E>): Effect.Effect<string | undefined> =>
  Effect.exit(effect).pipe(
    Effect.map((exit) => {
      if (Exit.isSuccess(exit)) return undefined;
      const cause = Cause.squash(exit.cause);
      return cause instanceof Error ? cause.message : String(cause);
    }),
  );

const UNASKED =
  "Copilot kept the sign-in without asking you about the file, so Gram removed it. Sign in again.";

/**
 * `CopilotAccountsShape` on `deps`: one sign-in or sign-out at a time. Nothing of a sign-in
 * outlives one that didn't finish (failed, declined, expired, cancelled, or the app quitting) or a
 * sign-out: once no runtime runs in Gram's Copilot home, Gram deletes the runtime's credential file
 * and checks that it is gone. A credential file Gram finds with no sign-in noted (a crash mid
 * sign-in) is deleted the same way.
 */
export const makeCopilotAccounts = (
  deps: CopilotAccountsDeps,
): Effect.Effect<CopilotAccountsShape, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { home } = deps.launcher;
    const timing = deps.timing ?? COPILOT_RUNTIME_TIMING;
    const settled = (): CopilotSignInPhase => {
      const noted = readCopilotSignIn(home);
      return noted === undefined
        ? { state: "signedOut" }
        : { state: "signedIn", login: noted.login, at: noted.at };
    };

    const purge = Effect.gen(function* () {
      yield* stopCopilotRuntimesIn(home.root, timing);
      const removal = yield* Effect.sync(() => removeCopilotCredential(home));
      if (!removal.gone) return yield* new SignInFailed({ message: removal.problem });
      yield* Effect.sync(() => removeCopilotUserCache(home));
    });
    const tidy = Effect.gen(function* () {
      const noted = readCopilotSignIn(home) !== undefined;
      const stored = copilotCredentialPresent(home);
      if (noted && !stored) yield* Effect.sync(() => forgetCopilotSignIn(home));
      if (!noted && stored) yield* purge;
    });

    const startup = yield* problemOf(tidy);
    const ref = yield* SubscriptionRef.make<CopilotAccount>({
      phase: settled(),
      runtime: deps.platformSupported ? "download" : "unsupported",
      credentialFile: home.credentialFile,
      ...(deps.deviceIdFile === undefined ? {} : { deviceIdFile: deps.deviceIdFile }),
      ...(startup === undefined ? {} : { error: startup }),
    });
    const flow = yield* FiberHandle.make<void, never>();
    const lock = yield* Semaphore.make(1);
    let answer: Deferred.Deferred<boolean> | undefined;

    const update = (change: (account: CopilotAccount) => CopilotAccount) =>
      SubscriptionRef.update(ref, change);
    const enter = (phase: CopilotSignInPhase) =>
      update(({ error: _error, ...account }) => ({ ...account, phase }));
    const settle = (error?: string) =>
      update(({ error: _error, ...account }) => ({
        ...account,
        phase: settled(),
        ...(error === undefined ? {} : { error }),
      }));
    const busy = SubscriptionRef.get(ref).pipe(
      Effect.map(({ phase }) => phase.state !== "signedIn" && phase.state !== "signedOut"),
    );

    const readiness = Effect.scoped(deps.launcher.runtimePath).pipe(
      Effect.map((path): CopilotRuntimeReadiness =>
        path !== undefined ? "ready" : deps.platformSupported ? "download" : "unsupported",
      ),
      Effect.result,
    );
    const refreshUnlocked = Effect.gen(function* () {
      if (yield* busy) return undefined;
      const tidied = yield* problemOf(tidy);
      const found = yield* readiness;
      const problem = found._tag === "Failure" ? found.failure.message : tidied;
      yield* update(({ error: _error, ...account }) => ({
        ...account,
        phase: settled(),
        ...(found._tag === "Success" ? { runtime: found.success } : {}),
        ...(problem === undefined ? {} : { error: problem }),
      }));
      return problem;
    });
    const refresh = refreshUnlocked.pipe(lock.withPermits(1));
    const get = refresh.pipe(Effect.andThen(SubscriptionRef.get(ref)));

    const finish = (client: CopilotClient, step: CopilotSignInStep, allowed: boolean | undefined) =>
      Effect.gen(function* () {
        if (step.kind === "declined") return yield* new SignInFailed({ message: DECLINED });
        if (step.kind === "failed") return yield* new SignInFailed({ message: step.message });
        if (step.kind !== "signedIn")
          return yield* new SignInFailed({ message: "Copilot's sign-in went out of order." });
        if (allowed === undefined) return yield* new SignInFailed({ message: UNASKED });
        if (!allowed) return yield* new SignInFailed({ message: DECLINED });
        const auth = yield* call(
          "Copilot didn't say how it is signed in",
          () => client.getAuthStatus(),
          timing.callTimeoutMs,
        );
        const login = auth.login ?? step.login;
        if (
          !auth.isAuthenticated ||
          auth.authType !== "user" ||
          login === undefined ||
          login === ""
        )
          return yield* new SignInFailed({ message: "Copilot didn't keep the sign-in." });
        yield* Effect.sync(() =>
          writeCopilotSignIn(home, { login, host: "github.com", at: deps.now() }),
        );
      });

    const awaitSignIn = (client: CopilotClient, flowId: string, first: CopilotSignInStep) =>
      Effect.gen(function* () {
        let step = first;
        let allowed: boolean | undefined;
        if (step.kind === "code") {
          yield* enter({
            state: "code",
            userCode: step.userCode,
            verificationUri: step.verificationUri,
            expiresAt: deps.now() + step.expiresInSeconds * 1000,
          });
          step = yield* call(
            "Copilot's sign-in didn't finish",
            () => advanceCopilotSignIn(client, flowId),
            step.expiresInSeconds * 1000 + CODE_GRACE_MS,
          );
        }
        if (step.kind === "consent") {
          const decided = yield* Deferred.make<boolean>();
          answer = decided;
          yield* enter({ state: "consent" });
          const allow = yield* Deferred.await(decided).pipe(
            Effect.timeoutOrElse({
              duration: CONSENT_WAIT_MS,
              orElse: () => Effect.succeed(false),
            }),
            Effect.ensuring(Effect.sync(() => (answer = undefined))),
          );
          allowed = allow;
          yield* enter({ state: "finishing" });
          step = yield* call(
            "Copilot's sign-in didn't finish",
            () => advanceCopilotSignIn(client, flowId, allow),
            timing.callTimeoutMs,
          );
        }
        yield* finish(client, step, allowed);
      });

    const deviceSignIn = (client: CopilotClient) =>
      Effect.gen(function* () {
        const begun = yield* call(
          "Copilot's sign-in didn't start",
          () => beginCopilotSignIn(client),
          timing.callTimeoutMs,
        );
        yield* awaitSignIn(client, begun.flowId, begun.step).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              cancelCopilotSignIn(client, begun.flowId).catch(() => undefined);
            }),
          ),
        );
      });

    const attempt = (needsDownload: boolean) =>
      Effect.gen(function* () {
        if (needsDownload) {
          yield* enter({ state: "downloading" });
          yield* deps.install.pipe(
            Effect.mapError(
              (error) =>
                new SignInFailed({ message: `Copilot's runtime didn't install: ${error.message}` }),
            ),
          );
          yield* update((account) => ({ ...account, runtime: "ready" }));
        }
        yield* enter({ state: "starting" });
        yield* Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* startCopilotForAccount(deps.launcher, timing).pipe(
              Effect.mapError((error) => new SignInFailed({ message: error.message })),
            );
            if (runtime === undefined)
              return yield* new SignInFailed({ message: "Copilot's runtime isn't installed." });
            yield* Effect.raceFirst(
              deviceSignIn(runtime.client),
              runtime.lost.pipe(Effect.mapError((lost) => new SignInFailed(lost))),
            );
          }),
        );
      });

    const afterSignIn = (failed: string | undefined) =>
      Effect.gen(function* () {
        const kept = readCopilotSignIn(home) !== undefined;
        const leftover = kept ? undefined : yield* problemOf(purge);
        yield* settle(
          failed !== undefined && leftover !== undefined
            ? `${failed} ${leftover}`
            : (failed ?? leftover),
        );
      });

    const runSignIn = (needsDownload: boolean) =>
      problemOf(attempt(needsDownload)).pipe(
        Effect.onExit((exit) => afterSignIn(Exit.isSuccess(exit) ? exit.value : undefined)),
        Effect.asVoid,
      );

    const signIn = (download: boolean) =>
      Effect.gen(function* () {
        if (yield* busy)
          return yield* new CopilotSignInRefused({
            reason: "busy",
            message: "Copilot's sign-in is already under way.",
          });
        const problem = yield* refreshUnlocked;
        const { runtime } = yield* SubscriptionRef.get(ref);
        if (problem !== undefined)
          return yield* new CopilotSignInRefused({ reason: "unavailable", message: problem });
        if (runtime === "unsupported")
          return yield* new CopilotSignInRefused({
            reason: "unsupported",
            message: "Gram has no Copilot runtime for this computer.",
          });
        if (runtime === "download" && !download)
          return yield* new CopilotSignInRefused({
            reason: "needs-download",
            message: "Copilot's runtime has to be downloaded first.",
          });
        yield* enter({ state: runtime === "download" ? "downloading" : "starting" });
        yield* FiberHandle.run(flow, runSignIn(runtime === "download"), { onlyIfMissing: true });
        return yield* SubscriptionRef.get(ref);
      }).pipe(lock.withPermits(1));

    const consent = (allow: boolean) =>
      Effect.gen(function* () {
        const waiting = answer;
        if (waiting === undefined)
          return yield* new CopilotSignInRefused({
            reason: "not-asked",
            message: "Copilot isn't asking about keeping the sign-in.",
          });
        answer = undefined;
        yield* Deferred.succeed(waiting, allow);
        return yield* SubscriptionRef.get(ref);
      });

    const cancel = Effect.gen(function* () {
      yield* FiberHandle.clear(flow);
      if (yield* busy) yield* settle();
      return yield* SubscriptionRef.get(ref);
    }).pipe(lock.withPermits(1));

    const signOut = Effect.gen(function* () {
      if (yield* busy)
        return yield* new CopilotSignInRefused({
          reason: "busy",
          message: "Wait for Copilot's sign-in to finish, or cancel it.",
        });
      yield* enter({ state: "signingOut" });
      const forgotten = yield* Effect.sync(() => forgetCopilotSignIn(home));
      yield* stopCopilotRuntimesIn(home.root, timing);
      yield* problemOf(
        Effect.scoped(
          Effect.gen(function* () {
            const runtime = yield* startCopilotForAccount(deps.launcher, timing);
            if (runtime !== undefined)
              yield* call(
                "Copilot didn't sign out",
                () => signOutCopilot(runtime.client),
                timing.callTimeoutMs,
              );
          }),
        ),
      );
      const left = yield* problemOf(purge);
      const unforgotten = forgotten
        ? undefined
        : `Gram couldn't forget the sign-in it noted in ${home.signInRecord}. Delete that file.`;
      yield* settle(
        [left, unforgotten].filter((each) => each !== undefined).join(" ") || undefined,
      );
      return yield* SubscriptionRef.get(ref);
    }).pipe(Effect.uninterruptible, lock.withPermits(1));

    return {
      get,
      watch: Stream.unwrap(refresh.pipe(Effect.as(SubscriptionRef.changes(ref)))),
      signIn,
      consent,
      cancel,
      signOut,
    };
  });
