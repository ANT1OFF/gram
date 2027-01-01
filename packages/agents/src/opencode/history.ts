import { type OpenCodeClient, OpenCodeRequestError } from "./client.ts";
import type { OpenCodeMessage } from "./protocol.ts";

/** Where a message is in a session's history. */
export interface OpenCodePlace {
  readonly messages: ReadonlyArray<OpenCodeMessage>;
  readonly index: number;
}

type HistoryClient = Pick<OpenCodeClient, "getSession" | "messages">;

/**
 * Where `messageId` is in `sessionId`. OpenCode copies a fork's messages in order under ids of
 * their own, so one the thread heard before the fork is found in the session forked from, and is at
 * the same place here. `undefined` when it isn't here; `unknown` when a fork's
 * origin no longer has it either, so its copy here can't be told; `unread` when that can't be read.
 */
export const placeOf = async (
  client: HistoryClient,
  sessionId: string,
  messageId: string,
): Promise<OpenCodePlace | "unknown" | "unread" | undefined> => {
  const messages = await client.messages(sessionId);
  const index = messages.findIndex(({ id }) => id === messageId);
  if (index !== -1) return { messages, index };
  const origin = (await client.getSession(sessionId))?.forkedFrom;
  if (origin === undefined) return undefined;
  const there = await placeOf(client, origin, messageId).catch((error: unknown) =>
    error instanceof OpenCodeRequestError && error.status === 404 ? undefined : ("unread" as const),
  );
  if (there === "unread") return "unread";
  if (there === undefined || there === "unknown") return "unknown";
  const same = messages[there.index];
  return same?.type === there.messages[there.index]?.type
    ? { messages, index: there.index }
    : undefined;
};

/** The first message after `place` that keeping the history up to it drops; none when it is last. */
export const nextAfter = ({ messages, index }: OpenCodePlace): string | undefined =>
  messages.slice(index + 1).find(({ type }) => type !== "idle")?.id;

/**
 * Whether the session's history lacks every message the thread last heard from it: its record is an
 * older copy. False when a fork's origin can't say.
 */
export const isBehind = async (
  client: HistoryClient,
  sessionId: string,
  lastHeard: ReadonlyArray<string>,
): Promise<boolean> => {
  for (const id of lastHeard)
    if ((await placeOf(client, sessionId, id)) !== undefined) return false;
  return lastHeard.length > 0;
};
