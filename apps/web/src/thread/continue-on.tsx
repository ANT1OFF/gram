import {
  isProviderRefusal,
  isSpendCap,
  type ModelRef,
  type Thread,
  type ThreadError,
  type ThreadId,
} from "@gram/contracts";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { allowedModels } from "@/composer/models";
import { shownModels } from "@/composer/shown-models";
import { useThreadsStore } from "@/stores/threads";

import { AGENT_SHORT, defaultTarget } from "./agent-switch-model";
import { useThreadDialogs } from "./thread-dialogs-store";
import { useSwitchOffers, type SwitchTarget } from "./use-switch-offer";

/** What the new agent is sent: the conversation went ahead of it, the stopped message included. */
export const CONTINUE_TEXT = "Continue where the last agent left off.";

/**
 * Whether another provider is a way past `error`: its own can't be reached, is out of usage, has no
 * such model or declined on its policy, which a person may take elsewhere. Not a spend cap, which
 * every model here counts against, nor a failure that isn't the provider's.
 */
export const anotherProviderHelps = (error: ThreadError): boolean =>
  error.kind === "rateLimit" ||
  error.kind === "network" ||
  error.kind === "modelUnavailable" ||
  (error.kind === "costGuard" && !isSpendCap(error)) ||
  isProviderRefusal(error) ||
  (error.kind === "unknown" && error.retryable && (error.httpStatus ?? 0) >= 500);

/**
 * Where the thread goes on: its profile's own backup when that is offered now, else the first agent
 * offered, on its model nearest the one that stopped. `undefined` where there is none to go to.
 */
export const continueTarget = (
  thread: Pick<Thread, "model" | "profile">,
  offers: readonly SwitchTarget[],
): { readonly model: ModelRef; readonly fresh: boolean } | undefined => {
  const open = offers.flatMap(({ offer, models }) => {
    const listed = shownModels(offer.to, allowedModels(models, offer.to, thread.profile)) ?? [];
    return offer.refusal === undefined && listed.length > 0 ? [{ offer, listed }] : [];
  });
  for (const { agent, model, effort } of thread.profile?.fallbacks ?? []) {
    const found = open.find((each) => each.offer.to === agent);
    if (agent === undefined || !found?.listed.some((each) => each.id === model)) continue;
    return {
      model: { agent, model, ...(effort === undefined ? {} : { variant: effort }) },
      fresh: found.offer.fresh !== undefined,
    };
  }
  for (const { offer, listed } of open) {
    const model = defaultTarget({ current: thread.model, to: offer.to, models: listed });
    if (model !== undefined) return { model, fresh: offer.fresh !== undefined };
  }
  return undefined;
};

/**
 * "Continue on Codex", beside a failure or a wait another provider gets past: one press moves the
 * thread there with its conversation and has it go on. An orchestrator's move has choices of its
 * own, so it opens the sheet. Nothing where there is no other agent to go to.
 */
export function ContinueOn({ threadId, size }: { threadId: ThreadId; size?: "sm" | "xs" }) {
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const offers = useSwitchOffers(threadId);
  return thread?.model === undefined ? null : (
    <ContinueOnOffered thread={thread} offers={offers} {...(size === undefined ? {} : { size })} />
  );
}

/** `ContinueOn` over the agents already found to be offered. */
export function ContinueOnOffered({
  thread,
  offers,
  size = "sm",
}: {
  thread: Pick<Thread, "id" | "model" | "profile" | "role">;
  offers: readonly SwitchTarget[];
  size?: "sm" | "xs";
}) {
  const api = useApi();
  const threadId = thread.id;
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState<string>();
  const target = continueTarget(thread, offers);
  if (target === undefined) return null;
  const { model, fresh } = target;
  const name = AGENT_SHORT[model.agent];
  const go = async () => {
    if (thread.role === "orchestrator") {
      useThreadDialogs.getState().open({ kind: "continueIn", threadId, to: model.agent });
      return;
    }
    setPending(true);
    setFailed(undefined);
    try {
      await (fresh ? api.startFreshOn(threadId, model) : api.switchAgent(threadId, model, {}));
      await api.send(threadId, { text: CONTINUE_TEXT });
    } catch (e) {
      console.error("continue on another agent", e);
      setFailed(`Couldn't continue on ${name}: ${errorMessage(e)}`);
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <Button
        size={size}
        variant={size === "xs" ? "ghost" : "outline"}
        data-testid="continue-on"
        pending={pending}
        pendingLabel={`Moving to ${name}…`}
        onClick={() => void go()}
      >
        {`Continue on ${name}`}
      </Button>
      {failed !== undefined && (
        <span role="alert" className="text-meta break-words text-foreground">
          {failed}
        </span>
      )}
    </>
  );
}
