import type { FeatureCard, FeatureCardWorker, PeopleNames, ThreadId } from "@gram/contracts";

/** A person's key: their subject, or `""` for work done for nobody. */
export type PersonKey = string;

const NOBODY: PersonKey = "";

type Card = Pick<FeatureCard, "workers">;

/** Two people's workers that change the same files. */
export interface WorkClash {
  readonly a: { readonly person: PersonKey; readonly worker: ThreadId; readonly title: string };
  readonly b: { readonly person: PersonKey; readonly worker: ThreadId; readonly title: string };
  readonly files: readonly string[];
}

const personOf = (worker: FeatureCardWorker): PersonKey => worker.startedBy ?? NOBODY;

const workersOf = (cards: readonly Card[]): readonly FeatureCardWorker[] =>
  cards.flatMap((card) => card.workers);

/** Whom each worker works for, by thread. */
export const personByWorker = (cards: readonly Card[]): ReadonlyMap<ThreadId, PersonKey> =>
  new Map(workersOf(cards).map((worker) => [worker.threadId, personOf(worker)] as const));

/** Whose work `cards` hold, each person once: you first, then as they appear. */
export const workPeople = (
  cards: readonly Card[],
  you: PersonKey | undefined,
): readonly PersonKey[] =>
  [...new Set(workersOf(cards).map(personOf))].toSorted(
    (a, b) => Number(b === you) - Number(a === you),
  );

/**
 * Where two people's workers change the same files (the card's advisory overlap), each pair once,
 * yours first. One person's own overlaps are the orchestrator's to sort out and are left out.
 */
export const workClashes = (
  cards: readonly Card[],
  you: PersonKey | undefined,
): readonly WorkClash[] => {
  const byId = new Map(workersOf(cards).map((worker) => [worker.threadId, worker] as const));
  const seen = new Set<string>();
  const clashes: WorkClash[] = [];
  for (const worker of byId.values()) {
    for (const id of worker.overlapsWith) {
      const other = byId.get(id);
      if (other === undefined || personOf(other) === personOf(worker)) continue;
      const key = [worker.threadId, id].toSorted().join(" ");
      if (seen.has(key)) continue;
      seen.add(key);
      const [first, second] = personOf(other) === you ? [other, worker] : [worker, other];
      const side = (each: FeatureCardWorker) => ({
        person: personOf(each),
        worker: each.threadId,
        title: each.title,
      });
      clashes.push({ a: side(first), b: side(second), files: worker.overlapFiles });
    }
  }
  return clashes.toSorted((x, y) => Number(y.a.person === you) - Number(x.a.person === you));
};

/** What a person is called: "You", their name, or "Someone else". */
export const personName = (
  key: PersonKey,
  names: PeopleNames | undefined,
  { capital = true }: { capital?: boolean } = {},
): string => {
  if (key !== NOBODY && key === names?.you) return capital ? "You" : "you";
  const name = names?.people.find((person) => person.id === key)?.name;
  return name ?? (capital ? "Someone else" : "someone else");
};
