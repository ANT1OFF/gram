import type { QuestionRequest, ThreadId } from "@gram/contracts";
import { createContext, useContext, useState } from "react";

import { Button } from "@/components/ui/button";
import { useMountEffect } from "@/lib/effects";
import { lazyPart, type LazyPart } from "@/lib/lazy-part";
import { thisLinkIsConstrained } from "@/shell/constrained-link";

import type AgentFormCard from "./agent-form-card";

/** Where the agent form card's code comes from: `agent-form-card.tsx`, apart from first paint. */
export const AgentFormSource = createContext<LazyPart<{ readonly default: typeof AgentFormCard }>>(
  lazyPart(() => import("./agent-form-card")),
);

/**
 * Fetches the agent form card's code as a thread opens, without waiting on it, so a form asked
 * later shows at once. Over a slow or metered link it waits for the first form instead.
 */
export function usePreloadAgentFormCard(): void {
  const forms = useContext(AgentFormSource);
  useMountEffect(() => {
    if (!thisLinkIsConstrained()) forms.preload().catch(() => {});
  });
}

/**
 * An agent's form card (`AgentFormCard`), from code loaded apart from the first paint. While it
 * loads nothing shows; if it fails to load, this card alone says so and offers to try again, and
 * the form stays pending. No load failure reaches an error boundary, so the thread's other cards
 * and the rest of the app carry on.
 */
export function LazyAgentFormCard({
  threadId,
  request,
}: {
  threadId: ThreadId;
  request: QuestionRequest;
}) {
  const forms = useContext(AgentFormSource);
  const [loaded, setLoaded] = useState(forms.current);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    forms.preload().then(setLoaded, () => setFailed(true));
  };
  useMountEffect(() => {
    if (loaded === undefined) load();
  });
  if (loaded !== undefined) {
    const Card = loaded.default;
    return <Card threadId={threadId} request={request} />;
  }
  if (!failed) return null;
  return (
    <section
      data-testid="agent-form-unloaded"
      data-request-id={request.id}
      className="flex flex-wrap items-center gap-2 rounded-(--radius-lg) border border-status-needs-mark/70 bg-card p-3 text-reading"
    >
      <p className="min-w-0 flex-1">Gram couldn&apos;t load this form. It is still waiting.</p>
      <Button size="sm" data-testid="agent-form-retry" onClick={load}>
        Try again
      </Button>
    </section>
  );
}
