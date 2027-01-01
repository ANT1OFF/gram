import * as Schema from "effect/Schema";

/**
 * What a host can do beyond its capabilities, named in its hello's `features`. Every one is
 * optional: a control plane uses it only on a host that names it, and a host without it loses only
 * that. On the wire these are plain strings, so a control plane reads a hello naming one it
 * doesn't know yet, and ignores it.
 *
 * `agent-opencode-gate`: its OpenCode sessions ask before every act that leaves the machine, in every
 * mode, only read in a side chat, and keep to a workspace's MCP servers.
 * `agent-antigravity-gate`: its Antigravity sessions ask before every command and connector call.
 * `no-command-sessions`: it holds a session to `HostSessionOpen.commands`. `runs-no-commands`: it was
 * started with `GRAM_HOST_COMMANDS=none`, so it refuses every other session but a side chat, and
 * terminals, jobs, checks, worktrees and tunnels.
 */
export const HostFeature = /* @__PURE__ */ Schema.Literals([
  "thread-places",
  "browser-policy",
  "session-retarget",
  "file-parts",
  "file-parts-contained",
  "file-parts-secrets",
  "wip-restore",
  "wip-restore-ref",
  "wip-restore-pending",
  "wip-restore-kept",
  "wip-keep",
  "agent-opencode",
  "agent-codex",
  "agent-opencode-sessions",
  "agent-opencode-gate",
  "agent-antigravity-gate",
  "agent-grok",
  "agent-antigravity",
  "agent-copilot",
  "account-scope",
  "shared-folders",
  "shared-lazy",
  "dream-sessions",
  "stop-going",
  "app-tools-tunnel",
  "loopback-tunnels",
  "open-ports",
  "worktree-hooks",
  "repository-check-setup",
  "memory-events",
  "session-carry",
  "stop-detached",
  "worker-jobs",
  "worker-waits",
  "job-tails",
  "read-only-sessions",
  "start-waits",
  "server-epoch",
  "checkpoints",
  "no-command-sessions",
  "runs-no-commands",
]);
export type HostFeature = typeof HostFeature.Type;
