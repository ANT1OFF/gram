import { randomUUID } from "node:crypto";

import { AgentUnavailable, MessageId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";

import { loginShellCli } from "../acp/live.ts";
import type { AgentHost } from "../host.ts";
import { makeCopilotHost } from "./host.ts";
import { bundledCopilotRuntime, copilotHome, prepareCopilotHome } from "./runtime.ts";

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

/**
 * `CopilotHost` on Gram's own Copilot runtime: the managed install, else the SDK's own platform
 * package where one is installed beside it (a checkout of Gram), with the login shell's
 * environment and Gram's Copilot home. Nothing starts until a session or a query needs it.
 */
export const CopilotHostLive = (config: CopilotHostLiveConfig): Layer.Layer<CopilotHost> =>
  Layer.effect(CopilotHost)(
    Effect.gen(function* () {
      const shell = yield* loginShellCli({
        agent: "copilot",
        command: "git",
        missing: COPILOT_NOT_SET_UP,
      });
      const home = copilotHome(config.dataDir);
      const runtimePath = Effect.gen(function* () {
        const managed = yield* config.managedRuntime;
        if (managed !== undefined) return managed;
        const bundled = bundledCopilotRuntime();
        if ("path" in bundled) return bundled.path;
        return yield* new AgentUnavailable({
          agent: "copilot",
          reason: "startup-failed",
          message: COPILOT_NOT_SET_UP,
        });
      });
      return makeCopilotHost({
        runtimePath: runtimePath.pipe(
          Effect.tap(() => Effect.sync(() => prepareCopilotHome(home))),
        ),
        home,
        inheritedEnv: shell.env,
        workDir: home.root,
        newMessageId: () => MessageId.make(randomUUID()),
      });
    }),
  );
