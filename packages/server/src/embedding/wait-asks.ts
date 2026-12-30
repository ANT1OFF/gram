import {
  type ThreadId,
  type WaitItem,
  WaitId,
  waitEndingOf,
  WAIT_ASK_PREFIX,
  waitAskId,
} from "@gram/contracts";
import * as Schema from "effect/Schema";
import type { AnswerNote } from "./event-sink.ts";

const decodeWaitId = Schema.decodeUnknownOption(WaitId);

/** What an ask id names: an item of a thread, as it waited after it was opened again `reopened` times. */
export interface AskedWait {
  readonly threadId: string;
  readonly waitId: WaitId;
  readonly reopened: number;
}

/** The thread and item an ask id names, or `undefined` for any other ask's id. */
export const parseWaitAskId = (id: string): AskedWait | undefined => {
  if (!id.startsWith(WAIT_ASK_PREFIX)) return undefined;
  const rest = id.slice(WAIT_ASK_PREFIX.length);
  const at = rest.lastIndexOf(":");
  if (at <= 0 || at === rest.length - 1) return undefined;
  const [, item = "", times] = /^(.*?)(?:\.([1-9]\d{0,8}))?$/su.exec(rest.slice(at + 1)) ?? [];
  const waitId = decodeWaitId(item);
  return waitId._tag === "None"
    ? undefined
    : { threadId: rest.slice(0, at), waitId: waitId.value, reopened: Number(times ?? 0) };
};

/**
 * The key of the card an item shows as it is now, `r<revision>`: an edit in place moves it on, so
 * a receiver shows what the item says now, and a Done given to the item as it read before is
 * refused rather than taken for what it says since.
 */
export const waitShown = (item: Pick<WaitItem, "revision">): string => `r${item.revision ?? 0}`;

/** The revision a card key names, or `undefined` for a key that isn't one of `waitShown`'s. */
export const revisionOfShown = (shown: string): number | undefined => {
  const match = /^r(\d{1,9})$/u.exec(shown);
  return match === null ? undefined : Number(match[1]);
};

/**
 * `ask.opened`'s data for an open item: `kind: "wait"`, with what the person is to do (`wait`),
 * its title, body, copy text and link as the item has them, and the person it waits on where the
 * server knew one. One opened again names the settled ask it follows, and `undoneBy`, who took their
 * Done back through that ask. Nothing of the thread's transcript goes with it.
 */
export const waitAsk = (
  threadId: ThreadId,
  item: WaitItem,
  undoneBy?: string,
): Record<string, unknown> => ({
  id: waitAskId(threadId, item),
  kind: "wait",
  wait: item.kind,
  shown: waitShown(item),
  title: item.title,
  ...(item.body === undefined ? {} : { body: item.body }),
  ...(item.copy === undefined ? {} : { copy: item.copy }),
  ...(item.link === undefined ? {} : { link: item.link }),
  ...(item.reopened === undefined
    ? {}
    : {
        follows: waitAskId(threadId, {
          id: item.id,
          ...(item.reopened === 1 ? {} : { reopened: item.reopened - 1 }),
        }),
      }),
  ...(undoneBy === undefined ? {} : { undoneBy }),
  ...(item.person === undefined ? {} : { assignees: [{ kind: "person", id: item.person }] }),
});

/**
 * `ask.resolved`'s data for an item that no longer waits: `answered` for a person's Done given
 * through `asks/answer` (`answer`, with who and the request's proof), else how it ended: `done`,
 * `dismissed` or `withdrawn`. One that can't be read, or was deleted, is `withdrawn`.
 */
export const waitResolution = (
  id: string,
  item: WaitItem | undefined,
  answer: AnswerNote | undefined,
): Record<string, unknown> => {
  const ending =
    item === undefined || item.deletedAt !== undefined
      ? "withdrawn"
      : (waitEndingOf(item) ?? "withdrawn");
  const ours =
    answer !== undefined &&
    item !== undefined &&
    item.resolvedBy === "user" &&
    answer.resolvedAt !== undefined &&
    item.resolvedAt === answer.resolvedAt;
  const by = ending === "done" && ours ? answer.answeredBy : undefined;
  return {
    id,
    how: by === undefined ? ending : "answered",
    ending,
    ...(by === undefined ? {} : { answeredBy: by }),
    ...(by === undefined || answer?.proof === undefined ? {} : { proof: answer.proof }),
  };
};
