import { randomUUID } from "node:crypto";

import { type AgentUnavailable, MessageId } from "@gram/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { AgentHost } from "../host.ts";
import { startAcpAgent } from "../acp/connection.ts";
import { loginShellCli } from "../acp/live.ts";
import { antigravityMcpConfig } from "./mcp-config.ts";
import { makeAntigravityHost } from "./session.ts";

export class AntigravityHost extends Context.Service<AntigravityHost, AgentHost>()(
  "@gram/agents/AntigravityHost",
) {}

export interface AntigravityHostLiveConfig {
  /**
   * The environment Antigravity starts with, given the login shell's, once its config folder of
   * Gram's own (`geminiDir`) is ready, so the person's Antigravity settings, permission rules,
   * hooks, servers, plugins, skills and rules stay out.
   */
  readonly ownedHome: (
    env: Record<string, string>,
  ) => Effect.Effect<Record<string, string>, AgentUnavailable>;
  /**
   * Antigravity's config folder (`--gemini-dir`), of Gram's own, in a folder whose name is its own:
   * a change the agent makes there shows its card outside Bypass.
   */
  readonly geminiDir: string;
  /** The file the machine says in how the person's Google plan stands (`withPlanStart`). */
  readonly startingFile?: string | undefined;
  /** Login shell for the PATH probe; defaults to `$SHELL`, then the platform's. */
  readonly shell?: string;
  /** An `agy` to use instead of the one on the login-shell PATH. */
  readonly binaryPath?: string;
  /**
   * The person's own Antigravity MCP config (`antigravityMcpConfigFile`), which Settings →
   * Connectors shows and changes on their word. Gram's threads don't load it. Absent: not offered.
   */
  readonly mcpConfigFile?: string;
}

/**
 * `AntigravityHost` backed by the user's installed Antigravity CLI (`agy`), found on the
 * login-shell PATH, with that shell's environment, on the user's own sign-in. Nothing is looked for
 * until a session or a list needs it.
 */
export const AntigravityHostLive = (
  config: AntigravityHostLiveConfig,
): Layer.Layer<AntigravityHost> =>
  Layer.effect(AntigravityHost)(
    Effect.gen(function* () {
      const cli = yield* loginShellCli({
        agent: "antigravity",
        command: "agy",
        missing: "No agy executable on the login-shell PATH. Install the Antigravity CLI first.",
        shell: config.shell,
        binaryPath: config.binaryPath,
      });
      const host = yield* makeAntigravityHost({
        binary: cli.binary,
        env: cli.env.pipe(Effect.flatMap(config.ownedHome)),
        usageEnv: cli.env,
        geminiDir: config.geminiDir,
        startingFile: config.startingFile,
        start: startAcpAgent,
        newMessageId: () => MessageId.make(randomUUID()),
      });
      return config.mcpConfigFile === undefined
        ? host
        : { ...host, mcpConfig: antigravityMcpConfig(config.mcpConfigFile) };
    }),
  );
