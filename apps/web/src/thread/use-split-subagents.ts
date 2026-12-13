import type { GramUIMessage } from "@gram/contracts";
import { useMemo, useRef } from "react";

import { useLayoutSync } from "@/lib/effects";

import {
  incrementalSplitSubagents,
  sameSubagentUsage,
  sameSubagents,
  type SplitMessages,
} from "./parts";

/**
 * `splitSubagents`, whose subagent and usage maps keep their identity while they hold the same
 * messages and snapshots: a frame that only grows the reply leaves Task rows, and the sets derived
 * from the maps, as they were, without rescanning unchanged history.
 */
export function useSplitSubagents(messages: readonly GramUIMessage[]): SplitMessages {
  const previous = useRef<
    { readonly messages: readonly GramUIMessage[]; readonly split: SplitMessages } | undefined
  >(undefined);
  const split = useMemo(() => {
    const kept = previous.current;
    const next = incrementalSplitSubagents(kept, messages);
    if (kept === undefined) return next;
    const children =
      next.children === kept.split.children || sameSubagents(kept.split.children, next.children)
        ? kept.split.children
        : next.children;
    const subagentUsage =
      next.subagentUsage === kept.split.subagentUsage ||
      sameSubagentUsage(kept.split.subagentUsage, next.subagentUsage)
        ? kept.split.subagentUsage
        : next.subagentUsage;
    return children === next.children && subagentUsage === next.subagentUsage
      ? next
      : { top: next.top, children, subagentUsage };
  }, [messages]);
  useLayoutSync(() => {
    previous.current = { messages, split };
  }, [messages, split]);
  return split;
}
