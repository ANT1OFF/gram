import type { HostFeature } from "@gram/contracts/host";

/**
 * The features this build's host names in its hello, beside its capabilities: all of
 * `ALL_HOST_FEATURES` but `agent-copilot` on Windows, where Gram doesn't run Copilot yet.
 */
export const hostFeaturesOn = (os: NodeJS.Platform): ReadonlyArray<HostFeature> =>
  os === "win32"
    ? ALL_HOST_FEATURES.filter((feature) => feature !== "agent-copilot")
    : ALL_HOST_FEATURES;

const ALL_HOST_FEATURES: ReadonlyArray<HostFeature> = [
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
  "agent-copilot",
  "shared-folders",
  "dream-sessions",
  "stop-going",
  "loopback-tunnels",
  "worktree-hooks",
  "repository-check-setup",
  "memory-events",
  "session-carry",
  "stop-detached",
];

/** What this machine's host names in its hello. */
export const HOST_FEATURES: ReadonlyArray<HostFeature> = hostFeaturesOn(process.platform);
