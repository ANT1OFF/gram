import type { GramUIMessage, GramUIMessageChunk, MessageId } from "@gram/contracts";
import type { InFlight, Runtime } from "./runtime-state.ts";

type Part = GramUIMessage["parts"][number];
type Card = Extract<Part, { type: `data-${string}` | "file" }>;

/**
 * A reply as the Gram before this one stored it, while the agent says it again. The agent never
 * says the cards Gram put in it (a shown file, a widget), so those go back in place.
 */
export interface StoredReply {
  readonly message: GramUIMessage;
  /** Its cards in order, each with how many of the agent's parts came before it. */
  readonly cards: ReadonlyArray<{ readonly after: number; readonly card: Card }>;
  /** How many parts the reply had when its cards were last put back. */
  checked: number;
}

const isCard = (part: Part): part is Card => part.type === "file" || part.type.startsWith("data-");

const isCardChunk = (chunk: GramUIMessageChunk): chunk is GramUIMessageChunk & Card =>
  chunk.type === "file" || chunk.type.startsWith("data-");

export const storedReply = (message: GramUIMessage): StoredReply => {
  let said = 0;
  const cards: Array<{ after: number; card: Card }> = [];
  for (const part of message.parts) {
    if (isCard(part)) cards.push({ after: said, card: part });
    else said++;
  }
  return { message, cards, checked: -1 };
};

const sameData = (a: Card, b: Part): boolean =>
  a.type !== "file" && a.type === b.type && "id" in b && a.id !== undefined && a.id === b.id;

const same = (a: Card, b: Card): boolean =>
  a.type === "file" ? b.type === "file" && a.url === b.url : sameData(a, b);

/**
 * The cards of `stored` that belong in a reply that now has `parts` and are not in it, or with
 * `ending` every one that is not. One shown twice counts twice.
 */
export const cardsDue = (
  stored: StoredReply,
  parts: GramUIMessage["parts"],
  ending: boolean,
): ReadonlyArray<GramUIMessageChunk> => {
  if (!ending && parts.length === stored.checked) return [];
  const left = parts.filter(isCard);
  const said = parts.length - left.length;
  const due = stored.cards.flatMap(({ after, card }) => {
    if (!ending && after > said) return [];
    const at = left.findIndex((other) => same(card, other));
    if (at !== -1) left.splice(at, 1);
    return at === -1 ? [card] : [];
  });
  stored.checked = parts.length + due.length;
  return due;
};

/** `message` with the card `chunk` carries: a new one last, one it has already in place. */
export const withCard = (message: GramUIMessage, chunk: GramUIMessageChunk): GramUIMessage => {
  if (!isCardChunk(chunk) || ("transient" in chunk && chunk.transient === true)) return message;
  const at = message.parts.findIndex((part) => sameData(chunk, part));
  return {
    ...message,
    parts:
      at === -1 ? [...message.parts, chunk] : message.parts.map((p, i) => (i === at ? chunk : p)),
  };
};

/** Whether `parts` have the very card `chunk` updates. */
export const showsCard = (parts: GramUIMessage["parts"], chunk: GramUIMessageChunk): boolean =>
  isCardChunk(chunk) && parts.some((part) => sameData(chunk, part));

/** The prefix of the messages Gram makes for a card of its own when no reply is open. */
export const DATA_MESSAGE_PREFIX = "app-";

/** Whether `message` is a reply of the agent's main conversation. */
export const isTopReply = ({ id, role, metadata }: GramUIMessage): boolean =>
  role === "assistant" &&
  metadata?.parentToolUseId === undefined &&
  !id.startsWith(DATA_MESSAGE_PREFIX);

/** The turn's latest reply as stored, while the agent, saying the turn again, has yet to reach it. */
export const storedAhead = (rt: Runtime): MessageId | undefined => {
  const latest = rt.turn?.reply;
  return rt.sayingAgain === true && latest !== undefined && !rt.open.has(latest)
    ? latest
    : undefined;
};

/** The stored copy of a reply the agent is still saying again, which is fuller than the reply. */
export const fullerCopy = (rt: Runtime, reply: InFlight): StoredReply | undefined =>
  rt.sayingAgain === true ? reply.stored : undefined;
