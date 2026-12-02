import type { WaitItem } from "@gram/contracts";
import type { UseQueryResult } from "@tanstack/react-query";

import { errorMessage, isNotImplemented } from "@/api/errors";
import type { ResumableSessions } from "@/resume/resume-sessions";
import type { ThreadSearchState } from "@/thread/use-thread-search";

/** Why the Reopen step lists nothing yet, or nothing at all. */
export function ReopenNote({
  query,
  empty,
}: {
  query: UseQueryResult<readonly WaitItem[]>;
  empty: boolean;
}) {
  const note = query.isPending
    ? "Looking for resolved items…"
    : query.isError
      ? `Couldn't list them: ${errorMessage(query.error)}`
      : empty
        ? "Nothing in this thread's Waiting on you was resolved in the last day."
        : undefined;
  if (!note) return null;
  return (
    <p
      role="status"
      data-testid="reopen-note"
      className="px-3 py-2 text-meta text-muted-foreground"
    >
      {note}
    </p>
  );
}

/** Why the Resume step lists nothing yet, or nothing at all. */
export function ResumeNote({
  query,
  empty,
}: {
  query: UseQueryResult<ResumableSessions>;
  empty: boolean;
}) {
  const note = query.isPending
    ? "Looking for past sessions…"
    : query.isError
      ? isNotImplemented(query.error)
        ? "Listing past sessions isn't available yet."
        : `Couldn't list past sessions: ${errorMessage(query.error)}`
      : !query.data.supported && query.data.failures.length === 0
        ? "No agent here can list its past sessions."
        : empty
          ? "No past sessions in this folder."
          : undefined;
  if (!note) return null;
  return (
    <p
      role="status"
      data-testid="resume-note"
      className="px-3 py-2 text-meta text-muted-foreground"
    >
      {note}
    </p>
  );
}

/** How the search of messages stands, when it has something to say. */
export function MessageSearchNote({ search }: { search: ThreadSearchState }) {
  const note =
    search.status === "searching"
      ? "Searching messages…"
      : search.status === "unavailable"
        ? "Message search isn't available yet."
        : search.status === "error"
          ? `Message search failed: ${search.message}`
          : search.status === "done" && search.truncated
            ? "More messages match; refine the search to narrow them down."
            : undefined;
  if (!note) return null;
  return (
    <p
      role="status"
      data-testid="message-search-note"
      className="px-3 py-2 text-meta text-muted-foreground"
    >
      {note}
    </p>
  );
}
