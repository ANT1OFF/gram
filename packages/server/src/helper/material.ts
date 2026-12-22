import { fieldsOf, type GramUIMessage, wordsOf } from "@gram/contracts";

import { redactText } from "../logging/redact.ts";

const field = (part: unknown, key: string): unknown => fieldsOf(part).get(key);

const oneLine = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const TARGET_KEYS = ["command", "file_path", "path", "pattern", "url", "query", "description"];

const toolLine = (part: object, type: string): string => {
  const named = field(part, "toolName");
  const name = typeof named === "string" ? named : type.slice("tool-".length);
  const input = field(part, "input");
  const target =
    typeof input === "object" && input !== null
      ? TARGET_KEYS.map((key) => field(input, key)).find((v) => typeof v === "string")
      : undefined;
  const state = field(part, "state");
  const outcome =
    state === "output-available" ? "ok" : state === "output-error" ? "failed" : "no result";
  return `Tool: ${name}${typeof target === "string" ? ` \`${oneLine(target, 120)}\`` : ""} → ${outcome}`;
};

const speakerOf = (message: GramUIMessage): string => {
  if (message.role !== "user") return "Assistant";
  const origin = message.parts.find((part) => part.type === "data-thread-origin")?.data;
  if (origin === undefined) return "User";
  const sender = origin.feature === undefined ? "Thread" : "Worker";
  return `${sender} “${oneLine(origin.title, 80)}” (not the user)`;
};

const messageBlock = (message: GramUIMessage): string | undefined => {
  if (message.metadata?.parentToolUseId !== undefined) return undefined;
  const lines: Array<string> = [];
  const texts: Array<string> = [];
  for (const part of message.parts) {
    const words = wordsOf(part);
    if (words !== undefined) {
      if (words.trim() !== "") texts.push(words.trim());
    } else if (part.type === "dynamic-tool" || part.type.startsWith("tool-")) {
      lines.push(toolLine(part, part.type));
    }
  }
  if (texts.length > 0) {
    lines.unshift(`${speakerOf(message)}: ${texts.join("\n\n")}`);
  }
  return lines.length === 0 ? undefined : lines.join("\n");
};

/**
 * `messages` fenced in `<conversation>` tags for a helper prompt, newest kept first within
 * `maxChars` (older ones are dropped whole, and a lone newest one too long is cut at its start),
 * token-shaped text scrubbed. The system prompt must declare the fenced text material, not a
 * message to the model: bare, "User: …" reads as a request, and the helper answers it.
 */
export const fenceConversation = (
  messages: ReadonlyArray<GramUIMessage>,
  options: { readonly maxChars: number },
): string => {
  const blocks = messages.flatMap((message) => {
    const block = messageBlock(message);
    return block === undefined ? [] : [redactText(block)];
  });
  const kept: Array<string> = [];
  let used = 0;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]!;
    if (used + block.length > options.maxChars) {
      if (kept.length === 0) kept.unshift(`…${block.slice(block.length - options.maxChars + 1)}`);
      break;
    }
    kept.unshift(block);
    used += block.length + 2;
  }
  return ["<conversation>", ...kept, "</conversation>"].join("\n\n");
};

/**
 * A helper's sentence without the backticks a model puts round a file or a command. It is shown as
 * plain text, so they are dropped rather than the sentence they are in.
 */
export const withoutCodeMarks = (text: string): string => text.replaceAll("`", "");
