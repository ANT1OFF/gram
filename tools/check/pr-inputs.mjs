import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLAUDE_AGENT_SDK_VERSION } from "../../packages/agents/src/claude/sdk-version.ts";
import { validateReleaseMetadata } from "../check-release-please.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

export function checkPrInputs(event, kind, branch, cwd = root) {
  if (event !== "pull_request" || kind !== "code") return;
  const read = (path) => readFileSync(join(cwd, path), "utf8");
  const version = validateReleaseMetadata(read).split("-")[0];
  const agents = JSON.parse(read("packages/agents/package.json"));
  assert.equal(
    agents.dependencies?.["@anthropic-ai/claude-agent-sdk"],
    CLAUDE_AGENT_SDK_VERSION,
    "Update the Agent SDK pin in packages/agents/src/claude/sdk-version.ts with packages/agents/package.json",
  );
  if (!branch?.startsWith("release-please--")) return;
  const dir = "apps/web/src/whats-new";
  const entries = readdirSync(join(cwd, dir), { withFileTypes: true });
  if (!entries.some((entry) => entry.isDirectory() && entry.name === version))
    throw new Error(
      `Add What's New cards in ${dir}/${version}/ before qualification (docs/RELEASING.md)`,
    );
}
