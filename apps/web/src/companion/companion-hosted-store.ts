import type { HostedCompanionTarget, HostedCompanionWhere } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import type { HostedCompanionFeedEvent } from "@/api/hosted-companion/types";
import type { Api } from "@/api/types";
import { useSubscription } from "@/lib/effects";

import {
  hostedChoice,
  type HostedPick,
  type HostedSeen,
  type Sending,
  stillSending,
  UNSEEN,
} from "./companion-hosted";

interface HostedState {
  readonly seen: Readonly<Record<string, HostedSeen>>;
  readonly sending: Readonly<Record<string, readonly Sending[]>>;
  readonly drafts: Readonly<Record<string, string>>;
}

/** What this window holds of hosted companions. The server is their home: none of it is stored. */
export const useHosted = create<HostedState>()(() => ({ seen: {}, sending: {}, drafts: {} }));

const NONE: readonly Sending[] = [];

const nextSeen = (before: HostedSeen, event: HostedCompanionFeedEvent): HostedSeen => {
  switch (event.type) {
    case "seen":
      return {
        account: event.account,
        view: event.view,
        messages: event.conversation.messages,
        working: event.conversation.working,
        more: event.conversation.more,
        problem: undefined,
      };
    case "problem":
      return {
        ...(event.problem.kind === "signIn" ? { ...UNSEEN, account: before.account } : before),
        problem: event.problem,
      };
    case "dropped":
      return { ...before, problem: { kind: "offline", text: "Gram is reconnecting." } };
  }
};

/**
 * Takes what the feed said about the companion under `choice`. What was typed and not sent stays
 * through signing out and in again, and goes when another account signs in.
 */
export const takeHosted = (choice: string, event: HostedCompanionFeedEvent): void =>
  useHosted.setState((s) => {
    const before = s.seen[choice] ?? UNSEEN;
    const seen = nextSeen(before, event);
    if (before.account !== undefined && seen.account !== before.account)
      return {
        seen: { ...s.seen, [choice]: seen },
        sending: { ...s.sending, [choice]: NONE },
        drafts: { ...s.drafts, [choice]: "" },
      };
    const sending = s.sending[choice] ?? NONE;
    const left =
      event.type === "seen"
        ? stillSending(sending, seen.messages, event.conversation.takenOver)
        : sending;
    return {
      seen: { ...s.seen, [choice]: seen },
      ...(left === sending ? {} : { sending: { ...s.sending, [choice]: left } }),
    };
  });

const setSending = (
  choice: string,
  change: (sending: readonly Sending[]) => readonly Sending[],
): void =>
  useHosted.setState((s) => ({
    sending: { ...s.sending, [choice]: change(s.sending[choice] ?? NONE) },
  }));

export const draftHosted = (choice: string, text: string): void =>
  useHosted.setState((s) => ({ drafts: { ...s.drafts, [choice]: text } }));

/** Takes a message that wasn't sent back out of the chat. */
export const dropHosted = (choice: string, key: string): void =>
  setSending(choice, (sending) => sending.filter((each) => each.key !== key));

const deliver = async (
  api: Pick<Api, "tellHostedCompanion">,
  where: HostedCompanionWhere,
  { account, key, text }: Pick<Sending, "account" | "key" | "text">,
): Promise<void> => {
  const choice = hostedChoice(where);
  const mark = (failed: string | undefined) =>
    setSending(choice, (sending) =>
      sending.map((each) => (each.key === key ? { ...each, failed } : each)),
    );
  mark(undefined);
  try {
    await api.tellHostedCompanion({
      origin: where.origin,
      workspaceId: where.workspaceId,
      account,
      key,
      text,
    });
  } catch (error) {
    mark(errorMessage(error) || "The server refused it.");
  }
};

/** Whether its conversation is in: until then there is no one to write as, and nowhere to show it. */
export const takesMessages = (seen: HostedSeen): seen is HostedSeen & { account: string } =>
  seen.view !== undefined && seen.account !== undefined;

/**
 * Sends a message: it shows at once, and stays with why when it isn't taken. Answers whether it
 * could be written at all (`takesMessages`); when not, the text is still the caller's.
 */
export const tellHosted = (
  api: Pick<Api, "tellHostedCompanion">,
  where: HostedCompanionWhere,
  text: string,
): boolean => {
  const choice = hostedChoice(where);
  const seen = useHosted.getState().seen[choice] ?? UNSEEN;
  if (!takesMessages(seen)) return false;
  const before = seen.messages.map((each) => each.id);
  const message: Sending = { account: seen.account, key: crypto.randomUUID(), text, before };
  setSending(choice, (sending) => [...sending, message]);
  void deliver(api, where, message);
  return true;
};

/** Sends a message that wasn't taken again, as the same message: the server takes it once. */
export const retryHosted = (
  api: Pick<Api, "tellHostedCompanion">,
  where: HostedCompanionWhere,
  message: Sending,
): Promise<void> => deliver(api, where, message);

/** Follows the companion `pick` names while the caller is mounted. */
export function useHostedCompanion(pick: HostedPick): HostedSeen {
  const api = useApi();
  const { origin, workspaceId } = pick;
  const choice = hostedChoice(pick);
  useSubscription(() => {
    const stop = new AbortController();
    const follow = async () => {
      for await (const event of api.hostedCompanionFeed({ origin, workspaceId }, stop.signal))
        takeHosted(choice, event);
    };
    follow().catch((error: unknown) => {
      if (stop.signal.aborted) return;
      takeHosted(choice, {
        type: "problem",
        problem: { kind: "refused", text: errorMessage(error) },
      });
    });
    return () => stop.abort();
  }, [api, origin, workspaceId, choice]);
  return useHosted((s) => s.seen[choice]) ?? UNSEEN;
}

export const useSending = (choice: string): readonly Sending[] =>
  useHosted((s) => s.sending[choice]) ?? NONE;

export const useHostedDraft = (choice: string): string => useHosted((s) => s.drafts[choice]) ?? "";

const NO_TARGETS: readonly HostedCompanionTarget[] = [];
const TARGETS_EVERY_MS = 30_000;

/** The hosted companions in reach, read again now and then: the person signs in elsewhere. */
export const useHostedTargets = (): readonly HostedCompanionTarget[] =>
  useHostedTargetsSettled().targets;

/** The same, and whether the first answer is in, or failed. */
export function useHostedTargetsSettled(): {
  readonly targets: readonly HostedCompanionTarget[];
  readonly settled: boolean;
} {
  const api = useApi();
  const { data, isPending } = useQuery({
    queryKey: ["hosted-companions"],
    queryFn: () => api.hostedCompanions(),
    refetchInterval: TARGETS_EVERY_MS,
    refetchOnWindowFocus: true,
  });
  return { targets: data ?? NO_TARGETS, settled: !isPending };
}
