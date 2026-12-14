import type { Label, Thread } from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { useApi } from "@/api/context";
import { useExternalSync } from "@/lib/effects";
import { cn } from "@/lib/utils";

import { LABELS_FRESH_MS } from "./use-thread-actions";

const COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl|oklch|oklab)a?\([\d\s.,%/-]+\))$/i;

/** The label's colour when it's a plain CSS colour, for tints; `undefined` for anything else. */
export const labelTint = (color: string): string | undefined =>
  COLOR.test(color.trim()) ? color.trim() : undefined;

/** The thread's label, resolved against the label list. */
export function useThreadLabel(thread: Thread | undefined): Label | undefined {
  const api = useApi();
  const queryClient = useQueryClient();
  const { data: labels } = useQuery({
    queryKey: ["labels"],
    queryFn: () => api.labels(),
    staleTime: LABELS_FRESH_MS,
  });
  const id = thread?.labels[0];
  const matched = id === undefined ? undefined : labels?.find((label) => label.id === id);
  const missedRef = useRef<string | undefined>(undefined);
  useExternalSync(() => {
    if (
      id !== undefined &&
      labels !== undefined &&
      matched === undefined &&
      missedRef.current !== id
    ) {
      missedRef.current = id;
      void queryClient.invalidateQueries({ queryKey: ["labels"] });
    }
  }, [id, labels, matched, queryClient]);
  return matched;
}

/**
 * The label's name as a chip with a colour dot; the name carries the meaning, never the colour alone.
 * `compact` is the sidebar row's, which already wears the colour down its edge: the dot alone, with
 * the name in the tooltip and for screen readers. A label without a plain colour keeps its name.
 * `neutral` is the thread header's: the name alone, no colour, so a red label never reads as an alarm.
 */
export function LabelChip({
  label,
  testId,
  className,
  compact = false,
  neutral = false,
}: {
  label: Label;
  testId: string;
  className?: string;
  compact?: boolean;
  neutral?: boolean;
}) {
  const tint = neutral ? undefined : labelTint(label.color);
  const dotOnly = compact && tint !== undefined;
  return (
    <span
      data-testid={testId}
      title={`Label: ${label.name}`}
      className={cn(
        "flex min-w-0 shrink items-center gap-1 leading-4",
        dotOnly ? "h-4" : "rounded-full border border-border px-1.5",
        compact && "max-w-24",
        className,
      )}
    >
      {tint && (
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: tint }}
        />
      )}
      <span className="sr-only">Label: </span>
      <span className={dotOnly ? "sr-only" : "truncate"}>{label.name}</span>
    </span>
  );
}
