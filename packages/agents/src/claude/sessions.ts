import type {
  importSessionToStore,
  SDKSessionInfo,
  SessionMessage,
  SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentSessionSummary,
  SessionPreview,
  SessionTranscriptMessage,
  SessionTranscriptTool,
} from "@gram/contracts";
import * as Effect from "effect/Effect";

import type { OpenSessionOptions } from "../host.ts";
import { previewOf } from "../session-preview.ts";
import { blockLine, blockText, contentOf, cutToolText } from "../transcript-text.ts";

/** An SDK session listing entry in contract shape, with the most specific title available. */
export const toSessionSummary = (info: SDKSessionInfo): AgentSessionSummary => {
  const title = [info.customTitle, info.summary, info.firstPrompt]
    .map((candidate) => candidate?.trim())
    .find((candidate) => candidate !== undefined && candidate !== "");
  return {
    agentSessionId: info.sessionId,
    title: title ?? info.sessionId,
    updatedAt: info.lastModified,
    ...(info.firstPrompt ? { firstPrompt: info.firstPrompt } : {}),
    ...(info.gitBranch ? { gitBranch: info.gitBranch } : {}),
    ...(info.cwd ? { cwd: info.cwd } : {}),
  };
};

/** A transcript entry's visible text: string content, or its text blocks joined; tool results have none. */
export const transcriptText = (message: unknown): string | undefined => {
  const content = contentOf(message);
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const texts = content.flatMap((block: unknown) => blockText(block) ?? []);
  return texts.length > 0 ? texts.join(" ") : undefined;
};

/** A past session's first prompt and last reply, from `getSessionMessages`; subagent turns don't count. */
export const toSessionPreview = (messages: ReadonlyArray<SessionMessage>): SessionPreview =>
  previewOf(
    messages
      .filter((m) => m.type !== "system" && m.parent_tool_use_id === null)
      .map((m) => ({
        role: m.type === "user" ? "user" : "assistant",
        text: transcriptText(m.message),
      })),
  );

const toolText = (value: unknown): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value === "" ? undefined : cutToolText(value);
  if (Array.isArray(value)) {
    return value.length === 0
      ? undefined
      : cutToolText(value.map((block: unknown) => blockLine(block)).join("\n"));
  }
  try {
    return cutToolText(JSON.stringify(value));
  } catch {
    return undefined;
  }
};

const blocksOf = (message: unknown): ReadonlyArray<Record<string, unknown>> => {
  const content = contentOf(message);
  if (!Array.isArray(content)) return [];
  return content.filter(
    (block: unknown): block is Record<string, unknown> =>
      typeof block === "object" && block !== null,
  );
};

/**
 * A past session in agent-neutral shape, from `getSessionMessages`: the main conversation only,
 * text blocks as the message's text, each `tool_use` as a tool entry that the matching
 * `tool_result` (which the SDK files under a user message) completes. Thinking blocks are left
 * out, and a message with neither text nor tools disappears.
 */
export const toSessionTranscript = (
  messages: ReadonlyArray<SessionMessage>,
): ReadonlyArray<SessionTranscriptMessage> => {
  const out: Array<{
    role: SessionTranscriptMessage["role"];
    text: string;
    tools: Array<SessionTranscriptTool>;
  }> = [];
  const calls = new Map<string, { entry: (typeof out)[number]; index: number }>();
  for (const message of messages) {
    if (message.parent_tool_use_id !== null) continue;
    const entry: (typeof out)[number] = {
      role: message.type,
      text: (transcriptText(message.message) ?? "").trim(),
      tools: [],
    };
    for (const block of blocksOf(message.message)) {
      if (block["type"] === "tool_use") {
        const name = typeof block["name"] === "string" ? block["name"] : "tool";
        const input = toolText(block["input"]);
        entry.tools.push({ name, ...(input === undefined ? {} : { input }) });
        if (typeof block["id"] === "string") {
          calls.set(block["id"], { entry, index: entry.tools.length - 1 });
        }
      } else if (block["type"] === "tool_result") {
        const id = block["tool_use_id"];
        const call = typeof id === "string" ? calls.get(id) : undefined;
        const output = toolText(block["content"]);
        if (call !== undefined && output !== undefined) {
          call.entry.tools[call.index] = { ...call.entry.tools[call.index]!, output };
        }
      }
    }
    if (entry.text !== "" || entry.tools.length > 0) out.push(entry);
  }
  return out.map(({ role, text, tools }) => ({
    role,
    text,
    ...(tools.length === 0 ? {} : { tools }),
  }));
};

const savedSession = async (
  readTranscript: typeof importSessionToStore,
  sessionId: string,
  dir: string,
  lastHeard: ReadonlyArray<string> = [],
): Promise<{ readonly cost: number; readonly behind: boolean }> => {
  let cost = 0;
  let any = false;
  let heard = false;
  const store = {
    append: async (_key: unknown, entries: ReadonlyArray<SessionStoreEntry>) => {
      for (const entry of entries) {
        const uuid = entry["uuid"];
        if (typeof uuid === "string") {
          any = true;
          heard ||= lastHeard.includes(uuid);
        }
        const total = entry["totalCostUSD"];
        if (entry.type !== "cost-state" || entry["sessionId"] !== sessionId) continue;
        if (typeof total === "number" && Number.isFinite(total) && total >= 0) cost = total;
      }
    },
    load: async () => null,
  };
  await readTranscript(sessionId, store, { dir }).catch(() => readTranscript(sessionId, store));
  return { cost, behind: any && !heard && lastHeard.length > 0 };
};

/**
 * What the transcript of the session `o` resumes says of it. Its cost as last saved (Claude Code's
 * `cost-state` entry), which a resumed or forked session starts its `total_cost_usd` from when the
 * CLI `restoresCost`; 0 when there is none. And whether it is `behind`: it could be read, and holds
 * none of `o.lastHeard`, the ids of a message the session sent.
 */
export const resumedFrom = (
  readTranscript: typeof importSessionToStore | undefined,
  o: Pick<OpenSessionOptions, "resumeId" | "cwd" | "lastHeard">,
  restoresCost: boolean,
): Effect.Effect<{ readonly cost: number; readonly behind: boolean }> => {
  const { resumeId, cwd, lastHeard } = o;
  const none = { cost: 0, behind: false };
  return resumeId === undefined ||
    readTranscript === undefined ||
    (!restoresCost && lastHeard === undefined)
    ? Effect.succeed(none)
    : Effect.tryPromise(() => savedSession(readTranscript, resumeId, cwd, lastHeard)).pipe(
        Effect.map((saved) => (restoresCost ? saved : { ...saved, cost: 0 })),
        Effect.orElseSucceed(() => none),
      );
};
