import { randomUUID } from "node:crypto";

import { AgentUnavailable, MessageId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { loginShellCli } from "../acp/live.ts";
import type { AgentHost } from "../host.ts";
import { makeCopilotHost } from "./host.ts";
import {
  startCopilotRuntime,
  type CopilotRuntime,
  type CopilotRuntimeTiming,
} from "./owned-runtime.ts";
import { bundledCopilotRuntime, copilotHome, type CopilotHome } from "./runtime.ts";
import { copilotHomeProblem, prepareCopilotHome } from "./home.ts";

export class CopilotHost extends Context.Service<CopilotHost, AgentHost>()(
  "@gram/agents/CopilotHost",
) {}

/** Why no session opens while Gram has no Copilot runtime of its own installed. */
export const COPILOT_NOT_SET_UP =
  "GitHub Copilot isn't set up in Gram yet: sign in to Copilot from Gram's settings.";

export interface CopilotHostLiveConfig {
  /** Gram's data folder, which holds Copilot's home (`copilot-owned-home`). */
  readonly dataDir: string;
  /**
   * The runtime Gram's managed store has installed and verified, if any, held for the current
   * scope so no install prunes it while it runs. The host never fetches one: that is the sign-in's
   * job, so nothing a thread does downloads a runtime.
   */
  readonly managedRuntime: Effect.Effect<string | undefined, AgentUnavailable, Scope.Scope>;
}

/** How Gram starts its Copilot runtime, for sessions and for the sign-in alike. */
export interface CopilotLauncher {
  readonly home: CopilotHome;
  /**
   * The runtime to start, held for the scope: the managed install, else the SDK's own platform
   * package where one is installed beside it (a checkout of Gram). `undefined` when Gram has
   * neither yet. Fails when Gram's home holds what Gram didn't write (`copilotHomeProblem`).
   */
  readonly runtimePath: Effect.Effect<string | undefined, AgentUnavailable, Scope.Scope>;
  /** The login shell's environment, before Gram holds back what it withholds from Copilot. */
  readonly inheritedEnv: Effect.Effect<Readonly<Record<string, string | undefined>>>;
}

export const makeCopilotLauncher = (
  config: CopilotHostLiveConfig,
): Effect.Effect<CopilotLauncher> =>
  Effect.gen(function* () {
    const shell = yield* loginShellCli({
      agent: "copilot",
      command: "git",
      missing: COPILOT_NOT_SET_UP,
    });
    const home = copilotHome(config.dataDir);
    const runtimePath = Effect.gen(function* () {
      const problem = copilotHomeProblem(prepareCopilotHome(home));
      if (problem !== undefined)
        return yield* new AgentUnavailable({
          agent: "copilot",
          reason: "startup-failed",
          message: problem,
        });
      const managed = yield* config.managedRuntime;
      if (managed !== undefined) return managed;
      const bundled = bundledCopilotRuntime();
      return "path" in bundled ? bundled.path : undefined;
    });
    return { home, runtimePath, inheritedEnv: shell.env };
  });

/**
 * A runtime on `launcher`'s, in Gram's home, for the sign-in and sign-out to talk to; `undefined`
 * when Gram has no runtime yet. Stopped when the scope closes.
 */
export const startCopilotForAccount = (
  launcher: CopilotLauncher,
  timing?: CopilotRuntimeTiming,
): Effect.Effect<CopilotRuntime | undefined, AgentUnavailable, Scope.Scope> =>
  Effect.gen(function* () {
    const runtimePath = yield* launcher.runtimePath;
    if (runtimePath === undefined) return undefined;
    const inheritedEnv = yield* launcher.inheritedEnv;
    return yield* startCopilotRuntime(
      { runtimePath, home: launcher.home, inheritedEnv, cwd: launcher.home.root },
      timing,
    ).pipe(
      Effect.mapError(
        (error) =>
          new AgentUnavailable({
            agent: "copilot",
            reason: "startup-failed",
            message: error.message,
          }),
      ),
    );
  });

/**
 * `CopilotHost` on Gram's own Copilot runtime (`makeCopilotLauncher`), with the login shell's
 * environment and Gram's Copilot home. Nothing starts until a session or a query needs it.
 */
export const CopilotHostLive = (config: CopilotHostLiveConfig): Layer.Layer<CopilotHost> =>
  Layer.effect(CopilotHost)(
    Effect.gen(function* () {
      const launcher = yield* makeCopilotLauncher(config);
      return makeCopilotHost({
        runtimePath: launcher.runtimePath.pipe(
          Effect.flatMap((path) =>
            path === undefined
              ? Effect.fail(
                  new AgentUnavailable({
                    agent: "copilot",
                    reason: "startup-failed",
                    message: COPILOT_NOT_SET_UP,
                  }),
                )
              : Effect.succeed(path),
          ),
        ),
        home: launcher.home,
        inheritedEnv: launcher.inheritedEnv,
        workDir: launcher.home.root,
        newMessageId: () => MessageId.make(randomUUID()),
      });
    }),
  );
