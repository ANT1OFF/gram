import type { GramUIMessage, ThreadId } from "@gram/contracts";
import { useCallback, useMemo } from "react";

import { useApi } from "@/api/context";
import { useServes } from "@/api/use-serves";
import { forgetOutgoing, resumeOutgoing } from "@/composer/outbox";
import { useExternalSync } from "@/lib/effects";
import { useThreadFeed } from "@/stores/feeds";
import { type Outgoing, outgoingTo, useOutgoingStore } from "@/stores/outgoing";
import { useThreadsStore } from "@/stores/threads";

const NONE: readonly Outgoing[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

const known = (entry: Outgoing, ids: ReadonlySet<string>) =>
  ids.has(entry.id) || (entry.arrivesAs !== undefined && ids.has(entry.arrivesAs));

const idsIn = (messages: readonly GramUIMessage[]): ReadonlySet<string> =>
  new Set(messages.flatMap(({ metadata }) => metadata?.clientMessageId ?? []));

/**
 * The messages this window is sending to a thread that nothing of the server's shows yet, by where
 * they stand. The server's copy, in the conversation or on the queue, is known by the message's id
 * and takes its place as it is drawn, so there is always exactly one. A steer goes through the
 * queue on its way: until it is answered it stays in the conversation, and `held` names it for the
 * queue to leave out.
 */
export function useOutgoing(threadId: ThreadId): {
  readonly conversation: readonly Outgoing[];
  readonly queue: readonly Outgoing[];
  readonly held: ReadonlySet<string>;
  /** Whether one whose words went back in the box may still arrive, or did after all. */
  readonly returned: "may arrive" | "arrived" | undefined;
} {
  const served = useServes("thread.messageStatus");
  const everything = useOutgoingStore((s) => s.all);
  const all = useMemo(
    () => (everything.length === 0 ? NONE : outgoingTo(everything, threadId)),
    [everything, threadId],
  );
  const arrived = useThreadFeed(
    all.length === 0 ? undefined : threadId,
    useCallback(
      (feed) => {
        if (all.length === 0) return "";
        const ids = idsIn(feed.messages);
        return all.flatMap((entry) => (known(entry, ids) ? [entry.id] : [])).join(" ");
      },
      [all],
    ),
  );
  const queue = useThreadsStore((s) => (all.length === 0 ? undefined : s.byId[threadId]?.queue));
  const { shown, held, done, returned } = useMemo(() => {
    if (all.length === 0) return { shown: NONE, held: NO_IDS, done: "", returned: undefined };
    const inFeed = new Set(arrived.split(" "));
    const queued = new Set((queue ?? []).flatMap(({ input }) => input.clientMessageId ?? []));
    const passing = (entry: Outgoing) =>
      entry.how !== "send" && entry.state === "sending" && !inFeed.has(entry.id);
    const here = (entry: Outgoing) =>
      inFeed.has(entry.id) || (known(entry, queued) && !passing(entry));
    const back = all.filter(({ state }) => state === "returned");
    return {
      returned: back.some(here)
        ? ("arrived" as const)
        : back.length > 0
          ? ("may arrive" as const)
          : undefined,
      shown: all.filter(
        (entry) =>
          !here(entry) &&
          entry.state !== "returned" &&
          ((served && entry.keyless !== true) ||
            entry.attempted !== true ||
            entry.state === "failed" ||
            entry.state === "unknown"),
      ),
      held: new Set(
        all.filter(passing).flatMap(({ id, arrivesAs }) => [id, ...(arrivesAs ? [arrivesAs] : [])]),
      ),
      done: all
        .flatMap((entry) =>
          here(entry) && entry.state !== "sending" && entry.state !== "returned" ? [entry.id] : [],
        )
        .join(" "),
    };
  }, [all, arrived, queue, served]);
  useExternalSync(() => {
    for (const id of done.split(" ")) if (id !== "") forgetOutgoing(id);
  }, [done]);
  return useMemo(
    () => ({
      conversation: shown.filter(({ place }) => place === "conversation"),
      queue: shown.filter(({ place }) => place === "queue"),
      held,
      returned,
    }),
    [shown, held, returned],
  );
}

/** Settles, once a thread is open, what a reload of the page cut off (`resumeOutgoing`). */
export function useResumeOutgoing(): void {
  const api = useApi();
  useExternalSync(() => resumeOutgoing(api), [api]);
}
