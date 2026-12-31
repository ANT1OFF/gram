import type {
  FsSearchLimit,
  FsSearchMatch,
  FsSearchRange,
  FsSearchResult,
  ThreadId,
} from "@gram/contracts";
import { useInfiniteQuery } from "@tanstack/react-query";
import { SquareArrowUpRightExit } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { formatCount } from "@/lib/format";
import { useOpenInEditor, useOpensLocally } from "@/editor/use-open-in-editor";
import { useDebounced } from "@/lib/timers";

import { useFilesAlone } from "./alone";
import type { TreeRoot } from "./file-tree";
import { filesProblem } from "./files-problem";
import type { FilesSearch } from "./files-store";

const MIN_SEARCH_LENGTH = 2;
const PAGE = 100;
const DEBOUNCE_MS = 250;

const LIMIT_TEXT: Record<FsSearchLimit, string> = {
  matches: "The search stopped at 2,000 results. Narrow it down to see the rest.",
  bytes: "The search stopped at its output limit. Narrow it down to see the rest.",
  time: "The search took too long and stopped. Narrow it down and try again.",
};

interface SearchFrom {
  readonly at: number;
  readonly offset: number;
}

const FROM_THE_START: SearchFrom = { at: 0, offset: 0 };

const searchedIn = async (
  roots: readonly (TreeRoot | undefined)[],
  from: SearchFrom,
  search: (root: string | undefined, offset: number) => Promise<FsSearchResult>,
): Promise<{
  readonly matches: readonly FsSearchMatch[];
  readonly next?: SearchFrom;
  readonly limitedBy?: FsSearchLimit;
}> => {
  const matches: FsSearchMatch[] = [];
  let limitedBy: FsSearchLimit | undefined;
  for (let at = from.at; at < roots.length; at += 1) {
    const root = roots[at];
    const page = await search(root?.path, at === from.at ? from.offset : 0);
    for (const match of page.matches)
      matches.push(
        root === undefined
          ? match
          : { ...match, relativePath: `${root.name}/${match.relativePath}` },
      );
    limitedBy ??= page.limitedBy;
    const next =
      page.nextOffset !== undefined
        ? { at, offset: page.nextOffset }
        : matches.length >= PAGE && at + 1 < roots.length
          ? { at: at + 1, offset: 0 }
          : undefined;
    if (next !== undefined)
      return { matches, next, ...(limitedBy === undefined ? {} : { limitedBy }) };
  }
  return { matches, ...(limitedBy === undefined ? {} : { limitedBy }) };
};

const count = (n: number, noun: string) => `${formatCount(n)} ${noun}${n === 1 ? "" : "s"}`;

/** The status line: what the search found, announced as it changes. */
export function searchStatus(
  state: "idle" | "pending" | "error" | "done",
  matches: ReadonlyArray<FsSearchMatch>,
  more: boolean,
): string {
  if (state === "idle")
    return `Type at least ${MIN_SEARCH_LENGTH} characters to search file contents.`;
  if (state === "pending") return "Searching…";
  if (state === "error") return "The search didn't run.";
  if (matches.length === 0) return "No matches";
  const files = new Set(matches.map((match) => match.relativePath)).size;
  return `${count(matches.length, "result")} in ${count(files, "file")}${more ? ", more to load" : ""}`;
}

/**
 * "Search in files": content matches in the checkout as a list of results, or in each of several
 * `roots` in turn, named before the path. Arrow keys move between results; Enter previews one at
 * its line; Shift+Enter opens it in the editor.
 */
export function FilesSearchResults({
  threadId,
  roots,
  search,
  onOpen,
  onExit,
}: {
  threadId: ThreadId;
  roots?: readonly TreeRoot[] | undefined;
  search: FilesSearch;
  onOpen: (match: FsSearchMatch) => void;
  /** Called on ArrowUp from the first result, to hand focus back to the search field. */
  onExit: () => void;
}) {
  const api = useApi();
  const debounced = useDebounced(search, DEBOUNCE_MS);
  const enabled = debounced.query.trim().length >= MIN_SEARCH_LENGTH;
  const several = roots !== undefined && roots.length > 1 ? roots : undefined;
  const results = useInfiniteQuery({
    queryKey: [
      "fs.search",
      threadId,
      debounced.query,
      debounced.regex,
      debounced.caseSensitive,
      several?.map(({ path }) => path),
    ],
    queryFn: ({ pageParam }) =>
      searchedIn(several ?? [undefined], pageParam, (root, offset) =>
        api.fsSearch(threadId, debounced.query, {
          ...(root === undefined ? {} : { root }),
          regex: debounced.regex,
          caseSensitive: debounced.caseSensitive,
          offset,
          limit: PAGE,
        }),
      ),
    initialPageParam: FROM_THE_START,
    getNextPageParam: (last) => last.next,
    enabled,
    retry: false,
    staleTime: 10_000,
  });
  const matches = results.data?.pages.flatMap((page) => page.matches) ?? [];
  const last = results.data?.pages.at(-1);
  const state = !enabled
    ? "idle"
    : results.status === "pending"
      ? "pending"
      : results.status === "error"
        ? "error"
        : "done";

  return (
    <div data-testid="files-search" className="flex flex-col text-meta">
      <p role="status" aria-live="polite" className="px-2 py-1.5 text-muted-foreground">
        {searchStatus(state, matches, last?.next !== undefined)}
      </p>
      {results.status === "error" && (
        <p role="alert" className="px-2 pb-2 text-destructive">
          {filesProblem(results.error)}
        </p>
      )}
      {last?.limitedBy && (
        <p className="px-2 pb-1.5 text-muted-foreground">{LIMIT_TEXT[last.limitedBy]}</p>
      )}
      {enabled && matches.length > 0 && (
        <ResultList
          key={JSON.stringify(debounced)}
          threadId={threadId}
          matches={matches}
          onOpen={onOpen}
          onExit={onExit}
        />
      )}
      {enabled && last?.next !== undefined && (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="m-1 self-start"
          pending={results.isFetchingNextPage}
          pendingLabel="Loading…"
          onClick={() => void results.fetchNextPage()}
        >
          Load more results
        </Button>
      )}
    </div>
  );
}

function ResultList({
  threadId,
  matches,
  onOpen,
  onExit,
}: {
  threadId: ThreadId;
  matches: ReadonlyArray<FsSearchMatch>;
  onOpen: (match: FsSearchMatch) => void;
  onExit: () => void;
}) {
  const openInEditor = useOpenInEditor();
  const alone = useFilesAlone() !== undefined;
  const local = useOpensLocally() && !alone;
  const [active, setActive] = useState(0);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);

  const focus = (index: number) => {
    const next = Math.max(0, Math.min(matches.length - 1, index));
    setActive(next);
    buttons.current[next]?.focus();
  };

  const onKeyDown = (index: number, match: FsSearchMatch) => (event: KeyboardEvent) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focus(index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (index === 0) onExit();
        else focus(index - 1);
        break;
      case "Home":
        event.preventDefault();
        focus(0);
        break;
      case "End":
        event.preventDefault();
        focus(matches.length - 1);
        break;
      case "Enter":
        if (event.shiftKey && local) {
          event.preventDefault();
          void openInEditor(match.path, { threadId, line: match.line });
        }
        break;
    }
  };

  return (
    <ul aria-label="Search results" className="flex flex-col pb-1">
      {matches.map((match, index) => (
        <li key={`${match.relativePath}:${match.line}`} className="group flex items-start">
          <button
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            data-search-result={index}
            tabIndex={index === Math.min(active, matches.length - 1) ? 0 : -1}
            aria-label={`${match.relativePath}, line ${match.line}: ${match.text.trim()}`}
            {...(local ? { "aria-keyshortcuts": "Shift+Enter" } : {})}
            title={
              local
                ? "Enter previews the file at this line; Shift+Enter opens it in your editor"
                : "Enter previews the file at this line"
            }
            onFocus={() => setActive(index)}
            onClick={() => onOpen(match)}
            onKeyDown={onKeyDown(index, match)}
            className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-sm px-2 py-1 text-left outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <span className="flex min-w-0 font-mono text-meta text-muted-foreground">
              <span className="truncate">{match.relativePath}</span>
              <span className="shrink-0">:{match.line}</span>
            </span>
            <span className="truncate font-mono">
              <Snippet text={match.text} ranges={match.ranges} />
            </span>
          </button>
          {local && (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              tabIndex={-1}
              aria-label={`Open ${match.relativePath} at line ${match.line} in editor`}
              title="Open in editor (Shift+Enter)"
              className="mt-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
              onClick={() => void openInEditor(match.path, { threadId, line: match.line })}
            >
              <SquareArrowUpRightExit />
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Snippet({ text, ranges }: { text: string; ranges: ReadonlyArray<FsSearchRange> }) {
  const parts = [];
  let at = text.length - text.trimStart().length;
  for (const range of ranges) {
    const start = Math.max(range.start, at);
    if (start >= range.end) continue;
    if (start > at) parts.push(<span key={`t${at}`}>{text.slice(at, start)}</span>);
    parts.push(
      <mark key={`m${start}`} className="rounded-xs bg-primary/25 text-foreground">
        {text.slice(start, range.end)}
      </mark>,
    );
    at = range.end;
  }
  if (at < text.length) parts.push(<span key={`t${at}`}>{text.slice(at)}</span>);
  return <>{parts}</>;
}
