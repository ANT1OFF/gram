import type { OutwardGate } from "@gram/agents";
import {
  connectorListed,
  profileAutonomyOf,
  type ProfileAutonomy,
  type Thread,
} from "@gram/contracts";
import type { SessionPolicy } from "../runtime/session-policy.ts";

const gateOf = (autonomy: ProfileAutonomy): OutwardGate | undefined =>
  autonomy === "supervised" ? "all" : autonomy === "publish" ? "irreversible" : undefined;

const stricter = (a: OutwardGate | undefined, b: OutwardGate | undefined) =>
  a === "all" || b === "all" ? "all" : (a ?? b);

const REPLIES_ARE_SENT = `# Answering the person

The person reads this conversation as a plain chat. They see what you send with \`message_user\`, on the MCP server named \`gram\` (search for it by that name if it isn't listed), and may see nothing else: not your other words, your reasoning or your tool calls.

- Send every answer, question and result with \`message_user\`. Write it to stand on its own, since they haven't seen the work behind it.
- When the work will take a while, send one short line first with \`more\` set, then the result when you have it. Don't narrate each step.
- End every turn having sent the answer, or what stopped you and what you need. After it, end the turn without repeating it. Where you are asked for a closing message, this is it.`;

/**
 * `policy` for a thread started from a profile; the same policy for any other thread.
 *
 * - The charter follows the instructions the policy already has, so it reads as the more specific,
 *   and how the thread answers the person (`ThreadProfile.replies`) follows the charter. An
 *   orchestrator's role says that itself.
 * - The gate is the profile's level, or the policy's own where that is stricter.
 * - The session is held to the profile's one MCP server, by its address, or to none. What the
 *   policy already keeps out stays out: its denylist is kept, and a server its allowlist or its
 *   denylist leaves out isn't given, so a profile only ever narrows.
 * - A thread that runs no commands (`ThreadProfile.commands`) gets no shared server, since one may
 *   be a program, and can't write to the sessions of others.
 */
export const withProfile = (
  policy: SessionPolicy,
  thread: Pick<Thread, "profile" | "role">,
): SessionPolicy => {
  const profile = thread.profile;
  if (profile === undefined) return policy;
  const charter = profile.charter.trim();
  const instructions = [
    policy.instructions,
    charter === "" ? undefined : charter,
    profile.replies === "sent" && thread.role !== "orchestrator" ? REPLIES_ARE_SENT : undefined,
  ]
    .filter((part) => part !== undefined)
    .join("\n\n");
  const server =
    profile.server === undefined ||
    (policy.mcpAllowlist !== undefined && !connectorListed(policy.mcpAllowlist, profile.server)) ||
    connectorListed(policy.mcpDenylist ?? [], profile.server)
      ? undefined
      : profile.server;
  const { mcpServer: _, browser: _browser, peerMessaging, ...rest } = policy;
  return {
    ...rest,
    ...(profile.commands === undefined
      ? peerMessaging === undefined
        ? {}
        : { peerMessaging }
      : { commands: profile.commands, noSharedServers: true }),
    ...(instructions === "" ? {} : { instructions }),
    outwardGate: stricter(policy.outwardGate, gateOf(profileAutonomyOf(profile))),
    mcpAllowlist: server === undefined ? [] : [server.url],
    ...(server === undefined ? {} : { mcpServer: server }),
  };
};
