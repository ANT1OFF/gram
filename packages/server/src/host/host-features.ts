import type { HostFeature } from "@gram/contracts/host";

/**
 * The features this build's host names in its hello, beside its capabilities. Not `agent-copilot`:
 * `gram-host` has no Copilot host yet, so GitHub Copilot runs only on the person's own computer, and
 * the release whose `gram-host` runs it will name the feature.
 */
export const HOST_FEATURES: ReadonlyArray<HostFeature> = [
  "app-tools-tunnel",
  "account-scope",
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
  "agent-grok",
  "agent-antigravity",
  "shared-folders",
  "dream-sessions",
  "stop-going",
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
];
