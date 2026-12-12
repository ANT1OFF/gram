import { CopilotClient } from "@microsoft/copilot-sdk";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";

import { copilotShimProblem } from "./gh-shim.ts";
import { prepareCopilotHome } from "./home.ts";
import {
  COPILOT_RUNTIME_VERSION,
  copilotClientOptions,
  copilotRuntimeEnv,
  type CopilotLaunch,
} from "./runtime.ts";

/** Copilot's runtime didn't start, or isn't the one Gram is pinned to. */
export class CopilotUnavailable extends Data.TaggedError("CopilotUnavailable")<{
  readonly message: string;
}> {}

/** Copilot's runtime stopped answering while Gram held it: it exited, crashed or hung. */
export class CopilotRuntimeLost extends Data.TaggedError("CopilotRuntimeLost")<{
  readonly message: string;
}> {}

export interface CopilotRuntimeTiming {
  /** How often a held runtime is pinged. */
  readonly pingEveryMs: number;
  /** How long a ping may go unanswered before the runtime counts as hung. */
  readonly pingTimeoutMs: number;
  /** How long an orderly stop may take before the runtime is killed. */
  readonly stopGraceMs: number;
  /** How long one call while a session opens (sign-in, create, MCP list) may go unanswered. */
  readonly callTimeoutMs: number;
}

export const COPILOT_RUNTIME_TIMING: CopilotRuntimeTiming = {
  pingEveryMs: 15_000,
  pingTimeoutMs: 10_000,
  stopGraceMs: 5_000,
  callTimeoutMs: 120_000,
};

/** A runtime Gram started and holds, until the scope it was started in closes. */
export interface CopilotRuntime {
  readonly client: CopilotClient;
  /**
   * Fails with `CopilotRuntimeLost` once a ping fails or goes unanswered, and never succeeds. The
   * SDK reports no exit of its own (#2904): a call under way fails when the runtime exits, but a
   * turn that only waits for events would wait for ever, so a session runs this beside each turn.
   */
  readonly lost: Effect.Effect<never, CopilotRuntimeLost>;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const stopClient = (client: CopilotClient, graceMs: number) =>
  Effect.promise(() => client.stop()).pipe(
    Effect.timeoutOption(graceMs),
    Effect.flatMap((stopped) =>
      Option.isSome(stopped) ? Effect.void : Effect.promise(() => client.forceStop()),
    ),
    Effect.ignore,
  );

const running = new Map<string, Set<CopilotClient>>();

const track = (home: string, client: CopilotClient) => {
  const clients = running.get(home) ?? new Set<CopilotClient>();
  running.set(home, clients);
  clients.add(client);
};

const untrack = (home: string, client: CopilotClient) => {
  const clients = running.get(home);
  clients?.delete(client);
  if (clients?.size === 0) running.delete(home);
};

/**
 * Stops every runtime this process started in the Copilot home `home` (sessions, queries, a
 * sign-in), waiting for each to exit: a sign-out does this so no runtime still holding the sign-in
 * outlives it or writes it back. A session whose runtime this stops ends as `lost`.
 */
export const stopCopilotRuntimesIn = (
  home: string,
  timing: CopilotRuntimeTiming = COPILOT_RUNTIME_TIMING,
): Effect.Effect<void> =>
  Effect.forEach(
    [...(running.get(home) ?? [])],
    (client) => stopClient(client, timing.stopGraceMs),
    { concurrency: "unbounded", discard: true },
  );

/**
 * Starts the pinned runtime as a child process over stdio (`copilotClientOptions`): no port, no
 * token an agent's command could inherit, and a runtime that exits once its input closes, so a
 * Gram that crashes leaves none behind. Refuses a runtime of another version than
 * `COPILOT_RUNTIME_VERSION`. Closing the scope stops it, and kills it after
 * `timing.stopGraceMs`. Starts nothing unless Gram's `gh` is in place, as Gram wrote it, runnable and
 * first on the runtime's `PATH` (`copilotShimProblem`), writing it again once if it isn't.
 */
export const startCopilotRuntime = (
  launch: CopilotLaunch,
  timing: CopilotRuntimeTiming = COPILOT_RUNTIME_TIMING,
): Effect.Effect<CopilotRuntime, CopilotUnavailable, Scope.Scope> =>
  Effect.gen(function* () {
    const home = launch.home.root;
    const shimProblem = () =>
      copilotShimProblem(launch.home, copilotRuntimeEnv(launch.inheritedEnv, launch.home)["PATH"]);
    if (shimProblem() !== undefined) prepareCopilotHome(launch.home);
    const refused = shimProblem();
    if (refused !== undefined) return yield* new CopilotUnavailable({ message: refused });
    const client = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const made = new CopilotClient(copilotClientOptions(launch));
        track(home, made);
        return made;
      }),
      (started) =>
        stopClient(started, timing.stopGraceMs).pipe(
          Effect.ensuring(Effect.sync(() => untrack(home, started))),
        ),
    );
    const status = yield* Effect.tryPromise({
      try: async () => {
        await client.start();
        return await client.getStatus();
      },
      catch: (error) =>
        new CopilotUnavailable({ message: `Copilot's runtime didn't start: ${describe(error)}` }),
    });
    if (status.version !== COPILOT_RUNTIME_VERSION)
      return yield* new CopilotUnavailable({
        message: `Copilot's runtime is ${status.version}, not the ${COPILOT_RUNTIME_VERSION} Gram is pinned to.`,
      });
    const ping = Effect.tryPromise({
      try: () => client.ping(),
      catch: (error) =>
        new CopilotRuntimeLost({ message: `Copilot's runtime stopped: ${describe(error)}` }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: timing.pingTimeoutMs,
        orElse: () =>
          Effect.fail(
            new CopilotRuntimeLost({
              message: `Copilot's runtime stopped answering for ${timing.pingTimeoutMs / 1000} s.`,
            }),
          ),
      }),
    );
    const lost = Effect.forever(Effect.sleep(timing.pingEveryMs).pipe(Effect.andThen(ping)));
    return { client, lost };
  });
