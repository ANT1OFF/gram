import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as Predicate from "effect/Predicate";

import { record } from "../acp/json.ts";
import type { Tampering } from "../acp/watch.ts";
import { present, RUNNABLE_CUSTOMIZATIONS } from "./workspace.ts";

const NO_COPIES =
  "Gram runs subagents in this same folder, not in a copy of the repository. Start it again with the workspace left out.";

const before = (matcher: string, command: string) => ({
  matcher,
  hooks: [{ type: "command", command }],
});

/**
 * The hooks Gram's Antigravity runs on. Antigravity types into a running command (`manage_task`)
 * and starts helpers (`invoke_subagent`, `swarm`) without asking. The hook makes it ask each time:
 * about typing, because a shell opened once could run anything after; about a helper, because
 * Antigravity reads the hooks again for it, so Gram looks at them first (`changedConfig`). A helper
 * on its own copy of the repository is refused here, with the reason: a refusal by Gram
 * (`autoAnswer`, all there is on Windows) ends the turn.
 */
export const ownedAntigravityHooks = (platform: NodeJS.Platform = process.platform) => {
  const ask = JSON.stringify({ decision: "force_ask" });
  const windows = platform === "win32";
  const asks = windows ? `echo ${ask}` : `echo '${ask}'`;
  const refuses = JSON.stringify({ decision: "deny", reason: NO_COPIES });
  const starts = windows
    ? asks
    : `if grep -qiE '"workspace" *: *"(branch|share)"'; then echo '${refuses}'; else ${asks}; fi`;
  return {
    "ask-first": {
      PreToolUse: [
        before("manage_task", asks),
        before("invoke_subagent", starts),
        before("swarm", starts),
      ],
    },
  };
};

/**
 * The hooks file in Gram's Antigravity config folder, and what Gram writes there. Antigravity reads
 * this one; one in `antigravity-cli` it moves here as it starts, and doesn't read after.
 */
export const OWNED_HOOKS_FILE = "config/hooks.json";
export const ownedHooksText = (): string => `${JSON.stringify(ownedAntigravityHooks(), null, 2)}\n`;

/** The MCP servers file in Gram's Antigravity config folder, which holds none. */
export const OWNED_SERVERS_FILE = "config/mcp_config.json";
export const ownedServersText = (): string => `${JSON.stringify({ mcpServers: {} }, null, 2)}\n`;

const PLANTABLE = [...RUNNABLE_CUSTOMIZATIONS, "agents"]
  .map((name) => join("config", name))
  .filter((name) => name !== OWNED_HOOKS_FILE && name !== OWNED_SERVERS_FILE);
const BUILT_IN_PLUGINS = "antigravity-cli/builtin/plugins";

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const inside = (path: string): ReadonlyArray<string> => {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
};

const holdsServers = (content: string): boolean => {
  try {
    const servers = record(JSON.parse(content))["mcpServers"];
    return Predicate.isObject(servers) && Object.keys(servers).length > 0;
  } catch {
    return false;
  }
};

const changed = (name: string, mayPass = false): Tampering => ({
  problem: `Antigravity's settings in Gram changed while it ran (${name}), and could let it act without asking. Gram stopped it; your next message starts it on fresh ones.`,
  mayPass,
});

/**
 * What in Gram's Antigravity config folder could change what Antigravity asks about: its hooks file
 * not as Gram wrote it, or hooks, plugins, sidecars, agents or MCP servers beside it. Antigravity reads
 * them again at each prompt and for each helper, and a hook can swap a call for another after its
 * card is made. Gram writes the folder afresh at each start, for which the hooks file is gone for a
 * moment. A guard, not a wall: a program that swaps a file and puts it back between two looks
 * isn't seen.
 */
export const changedConfig = (geminiDir: string): Tampering | undefined => {
  const planted = PLANTABLE.find((name) => present(join(geminiDir, name)));
  if (planted !== undefined) return changed(planted);
  const servers = read(join(geminiDir, OWNED_SERVERS_FILE));
  if (servers !== undefined && holdsServers(servers)) return changed(OWNED_SERVERS_FILE);
  const plugin = inside(join(geminiDir, BUILT_IN_PLUGINS)).find((name) =>
    present(join(geminiDir, BUILT_IN_PLUGINS, name, "hooks.json")),
  );
  if (plugin !== undefined) return changed(join(BUILT_IN_PLUGINS, plugin, "hooks.json"));
  const hooks = read(join(geminiDir, OWNED_HOOKS_FILE));
  return hooks === ownedHooksText() ? undefined : changed(OWNED_HOOKS_FILE, hooks === undefined);
};
