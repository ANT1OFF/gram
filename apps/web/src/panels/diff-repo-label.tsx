import type { ThreadId } from "@gram/contracts";

import { Hint } from "@/components/hint";
import { useThreadRepos } from "@/orchestration/use-thread-repos";

const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * The repository a diff is of, for a thread across several: the diff, the turn card and Undo follow
 * its own repository only, for now, and the hover names the ones left out.
 */
export function DiffRepoLabel({ threadId }: { threadId: ThreadId }) {
  const { names } = useThreadRepos(threadId);
  if (names === undefined || names.others.length === 0) return null;
  const left = names.others.length === 1 ? "isn't" : "aren't";
  return (
    <Hint
      label={`Shows ${names.primary} only, for now: ${listed(names.others)} ${left} in this diff yet`}
      side="bottom"
      render={<span data-testid="diff-repo" className="shrink-0 text-body font-semibold" />}
    >
      {names.primary}
    </Hint>
  );
}
