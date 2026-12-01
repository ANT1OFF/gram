import { ThreadId, type GramUIMessage } from "@gram/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  OPEN_ITEMS_FENCE,
  readOpenItemsBlock,
  type OpenItem,
  type OpenItemsInput,
} from "./open-items";

/**
 * A focus: the companion turned toward one connected source, read through the MCP server the
 * person's agent already has. Its own thread holds the standing instructions, answers questions
 * about the source and writes its open items in an `open-items` block. Configured by the person, kept
 * on this machine; Gram names no source of its own.
 */
export interface FocusSource {
  readonly id: string;
  /** The source's name, as the person knows it. */
  readonly name: string;
  /** The MCP server its tools come from, as the agent's config names it. */
  readonly server: string;
  /** The person's own words added to the standing instructions. */
  readonly notes?: string;
  /** The focus's thread once it has one. */
  readonly threadId?: ThreadId;
}

const FOCUS_PREFIX = "focus:";

export const focusChoice = (id: string): string => `${FOCUS_PREFIX}${id}`;

/** The focus a choice picks, or `undefined` for a workspace's or "All workspaces". */
export const focusOfChoice = (choice: string): string | undefined =>
  choice.startsWith(FOCUS_PREFIX) ? choice.slice(FOCUS_PREFIX.length) : undefined;

const SERVER_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** A focus id from its server's name: lower case, with anything else a dash. */
export const focusIdOf = (server: string): string =>
  server
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "focus";

const StoredFocus = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  server: Schema.optionalKey(Schema.String),
  notes: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
});
const decodeStored = Schema.decodeUnknownOption(StoredFocus);

/** The focus `input` describes, or the problem with it. */
export function readFocusSource(
  input: unknown,
):
  | { readonly ok: true; readonly source: FocusSource }
  | { readonly ok: false; readonly why: string } {
  const stored = Option.getOrUndefined(decodeStored(input));
  if (stored === undefined) return { ok: false, why: "Not a focus." };
  const { id, name, server, notes, threadId } = stored;
  if (server === undefined || !SERVER_NAME.test(server.trim()))
    return { ok: false, why: "Name the MCP server as your agent's config does." };
  const trimmed = server.trim();
  const shown = name !== undefined && name.trim() !== "" ? name.trim().slice(0, 60) : trimmed;
  return {
    ok: true,
    source: {
      id: id !== undefined && id !== "" ? id : focusIdOf(trimmed),
      name: shown,
      server: trimmed,
      ...(notes !== undefined && notes.trim() !== "" ? { notes: notes.trim().slice(0, 2000) } : {}),
      ...(threadId !== undefined && threadId !== "" ? { threadId: ThreadId.make(threadId) } : {}),
    },
  };
}

/** The stored focuses that still read as focuses, one per id. */
export function readFocuses(stored: unknown): readonly FocusSource[] {
  if (!Array.isArray(stored)) return [];
  const seen = new Set<string>();
  return stored.flatMap((each) => {
    const read = readFocusSource(each);
    if (!read.ok || seen.has(read.source.id)) return [];
    seen.add(read.source.id);
    return [read.source];
  });
}

/** The first words of a refresh, which the standing instructions answer with an `open-items` block. */
export const REFRESH_WORDS = "Refresh open items";

/**
 * The focus thread's first message: what it is for, that it reads only, and how it keeps the open
 * items. Anything that would change the source goes through the approval Gram asks for any tool.
 */
export function focusInstructions(source: FocusSource): string {
  const tools = `the \`${source.server}\` MCP server's tools`;
  return [
    `${INSTRUCTIONS_START}${source.name}, read through ${tools}.`,
    "",
    "Standing instructions:",
    `- Answer and summarise the person's ${source.name} work: what waits on them, approvals, runs and why they stopped, flows, agents, and the Gram threads ${source.name} started (Gram's \`list_threads\` shows who started each).`,
    `- Read only. Don't call a tool that starts, stops, decides, approves, edits, sends or changes access in ${source.name}. If the person asks for one, say what you would call; they confirm it, and the call asks them through Gram's approval as any tool does. Never approve anything for them.`,
    `- When a message starts "${REFRESH_WORDS}", read what is open now with read tools only, then reply in one line followed by a fenced \`${OPEN_ITEMS_FENCE}\` block of JSON, which the companion shows as a list and hides from the chat: {"source": "${source.name}", "items": [{"kind": "waiting" | "approval" | "failed" | "running" | "info", "title", "detail"?, "at"? (ISO time), "link"? (https), "ref"? (the source's id)}], "notChecked"?: [what you couldn't read]}. List what waits on the person, pending approvals, runs that failed in the last day and runs still going, newest first, at most 30. Write the block on every refresh, even when nothing changed.`,
    "- Keep replies short and lead with what needs the person.",
    ...(source.notes === undefined ? [] : ["", "The person adds:", source.notes]),
  ].join("\n");
}

const INSTRUCTIONS_START = "This thread is the companion's focus on ";

/** The person's messages in a focus's history, without the standing instructions and refreshes. */
export const withoutFocusControl = (history: readonly GramUIMessage[]): readonly GramUIMessage[] =>
  history.filter((message) => {
    if (message.role !== "user") return true;
    const first = message.parts.find((part) => part.type === "text");
    const words = first?.type === "text" ? first.text.trimStart() : "";
    return !words.startsWith(INSTRUCTIONS_START) && !words.startsWith(REFRESH_WORDS);
  });

/** A refresh, short enough to sit in the thread unnoticed. */
export const refreshAsk = (source: FocusSource): string =>
  `${REFRESH_WORDS} for ${source.name}: read only, then the \`${OPEN_ITEMS_FENCE}\` block even if nothing changed.`;

/** The latest open items a thread showed, and the message that showed them. */
export interface ShownItems extends OpenItemsInput {
  readonly messageId: string;
}

/** The open items of the thread's latest reply that wrote a block, or none yet. */
export function latestOpenItems(messages: readonly GramUIMessage[]): ShownItems | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "assistant") continue;
    for (let j = message.parts.length - 1; j >= 0; j--) {
      const part = message.parts[j]!;
      if (part.type !== "text" || !part.text.includes(OPEN_ITEMS_FENCE)) continue;
      const read = readOpenItemsBlock(part.text);
      if (read !== undefined) return { ...read, messageId: message.id };
    }
  }
  return undefined;
}

/** The sections the dropdown lists, in order, and which kinds each holds. */
export const ITEM_SECTIONS = [
  { title: "Waiting on you", kinds: ["waiting", "approval"] },
  { title: "Failed", kinds: ["failed"] },
  { title: "Running", kinds: ["running"] },
  { title: "Other", kinds: ["info"] },
] as const satisfies readonly { title: string; kinds: readonly OpenItem["kind"][] }[];

/** The items in sections, empty sections left out but for the first, which says none wait. */
export function itemSections(
  items: readonly OpenItem[],
): readonly { readonly title: string; readonly items: readonly OpenItem[] }[] {
  return ITEM_SECTIONS.flatMap((section, index) => {
    const held = items.filter((item) => (section.kinds as readonly string[]).includes(item.kind));
    return held.length > 0 || index === 0 ? [{ title: section.title, items: held }] : [];
  });
}

/** How many of the items wait on the person. */
export const waitingCount = (items: readonly OpenItem[]): number =>
  items.filter((item) => item.kind === "waiting" || item.kind === "approval").length;

/** A question about one item, for the chat's input. */
export const askAbout = (item: OpenItem): string =>
  `About "${item.title}"${item.ref === undefined ? "" : ` (${item.ref})`}: `;

/** The focus's open items are old enough to read again when the dropdown opens. */
export const STALE_MS = 15 * 60_000;
