import type { FeatureCard, PeopleNames, ThreadId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { CircleAlert, X } from "lucide-react";
import { useMemo, useState } from "react";

import { useApi } from "@/api/context";
import { useServes } from "@/api/use-serves";
import { Button } from "@/components/ui/button";
import { FOCUS_RING } from "@/lib/selection";
import { cn } from "@/lib/utils";

import {
  personByWorker,
  personName,
  workClashes,
  workPeople,
  type PersonKey,
  type WorkClash,
} from "./work-people";

function usePeopleNames(keys: readonly PersonKey[]): PeopleNames | undefined {
  const api = useApi();
  const served = useServes("people.names");
  const ids = keys.filter((key) => key !== "").toSorted();
  const names = useQuery({
    queryKey: ["people", "names", ids],
    queryFn: () => api.peopleNames(ids),
    enabled: served && ids.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return names.data;
}

/** Whose work a workspace's list holds, once it is more than one person's. */
export interface SharedWork {
  readonly people: readonly { readonly key: PersonKey; readonly name: string }[];
  readonly clashes: readonly WorkClash[];
  readonly names: PeopleNames | undefined;
  of(threadId: ThreadId): PersonKey | undefined;
}

/** `SharedWork` for a workspace's cards; `undefined` while one person has all of it. */
export function useSharedWork(cards: readonly FeatureCard[]): SharedWork | undefined {
  const owners = useMemo(() => personByWorker(cards), [cards]);
  const shared = useMemo(() => new Set(owners.values()).size > 1, [owners]);
  const names = usePeopleNames(
    useMemo(() => (shared ? workPeople(cards, undefined) : []), [cards, shared]),
  );
  return useMemo(() => {
    if (!shared) return undefined;
    const you = names?.you;
    return {
      people: workPeople(cards, you).map((key) => ({ key, name: personName(key, names) })),
      clashes: workClashes(cards, you),
      names,
      of: (threadId: ThreadId) => owners.get(threadId),
    };
  }, [cards, names, owners, shared]);
}

const keyOf = (clash: WorkClash) => `${clash.a.worker} ${clash.b.worker}`;

/** The first place two people's work meets in the same files, each side a click away. */
export function ClashLine({
  work,
  onOpen,
}: {
  work: SharedWork;
  onOpen: (threadId: ThreadId) => void;
}) {
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const open = work.clashes.filter((clash) => !dismissed.has(keyOf(clash)));
  const clash = open[0];
  if (clash === undefined) return null;
  const whose = (person: PersonKey, first: boolean) => {
    const name = personName(person, work.names, { capital: first });
    return name === "You" ? "Your" : name === "you" ? "your" : `${name}'s`;
  };
  const link = (side: WorkClash["a"]) => (
    <button
      type="button"
      onClick={() => onOpen(side.worker)}
      className={cn("rounded-sm font-medium text-foreground hover:underline", FOCUS_RING)}
    >
      {side.title}
    </button>
  );
  return (
    <div
      role="status"
      data-testid="work-clash"
      className="flex shrink-0 items-start gap-2 text-meta text-muted-foreground"
    >
      <CircleAlert aria-hidden className="mt-0.5 size-icon-row shrink-0" />
      <span className="min-w-0 flex-1">
        {whose(clash.a.person, true)} {link(clash.a)} and {whose(clash.b.person, false)}{" "}
        {link(clash.b)} both change{" "}
        <span className="font-mono">{clash.files.slice(0, 2).join(", ")}</span>
        {open.length > 1 && ` · ${open.length - 1} more`}
      </span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Dismiss"
        onClick={() => setDismissed((previous) => new Set(previous).add(keyOf(clash)))}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}
