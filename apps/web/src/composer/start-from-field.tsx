import type { StartFromItem } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { CircleDot, GitBranch, GitMerge, GitPullRequest, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { useDebounced } from "@/lib/timers";
import { cn } from "@/lib/utils";

import {
  branchOfRef,
  matchBranches,
  parseStartFrom,
  quotedIssueText,
  type StartFromPick,
} from "./start-from";

const labelCls = "text-meta font-medium text-muted-foreground";
const inputCls =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-reading outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

const SEARCH_AFTER_TYPING_STOPS_MS = 200;

type Row =
  | { readonly kind: "item"; readonly item: StartFromItem }
  | { readonly kind: "branch"; readonly ref: string };

const rowKey = (row: Row) =>
  row.kind === "branch"
    ? `branch:${row.ref}`
    : `${row.item.kind}:${row.item.repo}#${row.item.number}`;

function ItemGlyph({ item }: { item: Pick<StartFromItem, "kind" | "state"> }) {
  const Icon =
    item.kind === "issue" ? CircleDot : item.state === "merged" ? GitMerge : GitPullRequest;
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-icon-row shrink-0 text-muted-foreground",
        item.kind === "pr" && item.state === "merged" && "text-merged",
      )}
    />
  );
}

const kindWord = (item: StartFromItem) =>
  `${item.kind === "issue" ? "Issue" : "PR"} · ${item.state}`;

function PickedChip({ pick, onClear }: { pick: StartFromPick; onClear: () => void }) {
  const item = pick.kind === "issue" ? pick.issue : pick.kind === "pr" ? pick.pr : undefined;
  return (
    <span
      data-testid="start-from-picked"
      className="flex h-8 max-w-full min-w-0 items-center gap-1.5 self-start rounded-lg border border-border pr-0.5 pl-2 text-body"
    >
      {item === undefined ? (
        <>
          <GitBranch aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-meta">
            {branchOfRef(pick.kind === "branch" ? pick.ref : "")}
          </span>
        </>
      ) : (
        <>
          <ItemGlyph item={item} />
          <span className="shrink-0 font-mono text-meta text-muted-foreground">#{item.number}</span>
          <span className="truncate" title={item.title}>
            {item.title}
          </span>
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Clear Start from"
        title="Clear Start from"
        onClick={onClear}
      >
        <X />
      </Button>
    </span>
  );
}

/**
 * New's Start from: an issue, a PR or a branch, by number, URL or name. Branches match from the
 * repository's list as the text changes; issues and PRs come from the user's own `gh` once typing
 * stops. Without `gh`, or signed out, it says so in a line and still finds branches.
 */
export function StartFromField({
  repoPath,
  value,
  onChange,
  disabled = false,
  pending,
}: {
  /** What a seeded pick is doing (reading an issue the palette named), or why it failed. */
  pending?: string | undefined;
  /** The repository New starts in; "" when none is picked yet. */
  repoPath: string;
  value: StartFromPick | undefined;
  onChange: (next: StartFromPick | undefined) => void;
  disabled?: boolean;
}) {
  const api = useApi();
  const id = useId();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [cursorAt, setCursorAt] = useState({ typed: "", index: 0 });
  const [picking, setPicking] = useState<string>();
  const [pickError, setPickError] = useState<string>();
  const typed = useDebounced(text.trim(), SEARCH_AFTER_TYPING_STOPS_MS);
  const ref = parseStartFrom(typed);

  const branches = useQuery({
    queryKey: ["branches", repoPath],
    queryFn: () => api.branches(repoPath),
    enabled: repoPath !== "",
  });
  const searchable =
    ref !== undefined && (ref.kind !== "text" || ref.text.length >= 3) && repoPath !== "";
  const search = useQuery({
    queryKey: ["startFrom.search", repoPath, typed],
    queryFn: () =>
      api.startFromSearch({
        projectRoot: repoPath,
        query: ref?.kind === "text" ? ref.text : "",
        ...(ref !== undefined && ref.kind !== "text"
          ? { number: ref.number, ...(ref.repo === undefined ? {} : { repo: ref.repo }) }
          : {}),
      }),
    enabled: searchable,
    retry: false,
    staleTime: 30_000,
  });
  const reach = useQuery({
    queryKey: ["startFrom.reach", repoPath],
    queryFn: () => api.startFromSearch({ projectRoot: repoPath, query: "" }),
    enabled: repoPath !== "",
    retry: false,
    staleTime: 60_000,
  });
  const gh = search.data?.gh ?? reach.data?.gh;
  const origin = search.data?.origin ?? reach.data?.origin;

  const rows: Row[] = [
    ...(searchable && search.data !== undefined
      ? search.data.items.map((item): Row => ({ kind: "item", item }))
      : []),
    ...matchBranches(
      branches.data?.branches ?? [],
      ref?.kind === "text" ? ref.text : "",
      branches.data?.default,
    ).map((branchRef): Row => ({ kind: "branch", ref: branchRef })),
  ];
  const shown = open && text.trim() !== "" && rows.length > 0;
  const cursor = cursorAt.typed === typed ? cursorAt.index : 0;
  const setCursor = (index: number) => setCursorAt({ typed, index });
  const active = Math.min(cursor, Math.max(rows.length - 1, 0));

  const elsewhere =
    ref !== undefined &&
    ref.kind !== "text" &&
    ref.repo !== undefined &&
    origin !== undefined &&
    ref.repo.toLowerCase() !== origin.toLowerCase()
      ? ref.repo
      : undefined;

  const pick = async (row: Row) => {
    setOpen(false);
    setPickError(undefined);
    if (row.kind === "branch") {
      onChange({ kind: "branch", ref: row.ref });
      setText("");
      return;
    }
    if (row.item.kind === "pr") {
      onChange({ kind: "pr", pr: row.item });
      setText("");
      return;
    }
    setPicking(`#${row.item.number}`);
    try {
      const issue = await api.startFromIssue(repoPath, row.item.repo, row.item.number);
      onChange({ kind: "issue", issue });
      setText("");
    } catch (e) {
      setPickError(errorMessage(e) || `Couldn't read #${row.item.number}.`);
    } finally {
      setPicking(undefined);
    }
  };

  let note: ReactNode;
  if (pending !== undefined && value === undefined) note = pending;
  else if (repoPath === "") note = undefined;
  else if (gh === "missing" || gh === "signedOut")
    note = (
      <>
        Issues and PRs come from the GitHub CLI, which{" "}
        {gh === "missing" ? "isn't installed here" : "isn't signed in"}.{" "}
        {gh === "signedOut" && (
          <>
            Run <code className="font-mono">gh auth login</code> in a terminal, then try again.{" "}
          </>
        )}
        Branches work without it.
      </>
    );
  else if (elsewhere !== undefined)
    note = `That's ${elsewhere}, not this repository (${origin}). Pick its repository under Where it runs to start from it.`;
  else if (picking !== undefined) note = `Reading ${picking}…`;
  else if (pickError !== undefined) note = pickError;
  else if (search.isError) note = `Couldn't search GitHub: ${errorMessage(search.error)}`;
  else if (
    searchable &&
    search.isSuccess &&
    rows.length === 0 &&
    text.trim() === typed &&
    origin === undefined
  )
    note = "This repository's origin isn't on GitHub, so only its branches can be picked.";
  else if (searchable && search.isSuccess && rows.length === 0 && text.trim() === typed)
    note = "No matches";

  return (
    <div className="relative flex flex-col gap-2 pb-2" data-testid="start-from">
      <label htmlFor={`${id}-input`} className={labelCls}>
        Start from
      </label>
      {value !== undefined ? (
        <PickedChip pick={value} onClear={() => onChange(undefined)} />
      ) : (
        <input
          id={`${id}-input`}
          aria-label="Start from"
          role="combobox"
          aria-expanded={shown}
          aria-controls={shown ? `${id}-list` : undefined}
          aria-activedescendant={shown ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled || repoPath === ""}
          className={inputCls}
          placeholder={
            repoPath === ""
              ? "Pick a repository first"
              : "Issue, PR or branch: #123, a URL or a branch name (optional)"
          }
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (!shown) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setCursor((active + 1) % rows.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setCursor((active - 1 + rows.length) % rows.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              void pick(rows[active]!);
            } else if (event.key === "Escape") {
              event.preventDefault();
              setOpen(false);
            }
          }}
        />
      )}
      {note !== undefined && (
        <p role="status" data-testid="start-from-note" className="text-meta text-muted-foreground">
          {note}
        </p>
      )}
      {shown && value === undefined && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Start from"
          className="gram-pop absolute top-16 right-0 left-0 isolate z-20 max-h-72 overflow-y-auto rounded-lg border border-edge bg-popover p-1 shadow-overlay"
        >
          {rows.map((row, index) => (
            <li
              key={rowKey(row)}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setCursor(index)}
              onClick={() => void pick(row)}
              className={cn(
                "flex min-h-9 cursor-default items-center gap-2 rounded-md px-2 text-body",
                index === active && "row-cursor",
              )}
            >
              {row.kind === "branch" ? (
                <>
                  <GitBranch aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate font-mono text-meta">
                    {branchOfRef(row.ref)}
                  </span>
                  <span className="shrink-0 text-meta text-muted-foreground">Branch</span>
                </>
              ) : (
                <>
                  <ItemGlyph item={row.item} />
                  <span className="shrink-0 font-mono text-meta text-muted-foreground">
                    #{row.item.number}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{row.item.title}</span>
                  <span className="shrink-0 text-meta text-muted-foreground">
                    {kindWord(row.item)}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The picked issue inside the draft's slab: its title and body as the agent gets them, quoted and
 * read-only, so the person sees what goes with their words and that it isn't theirs.
 */
export function StartFromQuote({ pick }: { pick: StartFromPick | undefined }) {
  if (pick?.kind !== "issue") return null;
  return (
    <figure data-testid="start-from-quote" className="mx-3 mt-3 flex flex-col gap-1">
      <figcaption className="text-meta text-muted-foreground">
        {`Issue #${pick.issue.number} from ${pick.issue.repo}, quoted for the agent as GitHub's text`}
      </figcaption>
      <blockquote className="max-h-40 overflow-y-auto rounded-sm bg-muted px-3 py-2 font-mono text-meta whitespace-pre-wrap text-muted-foreground">
        {quotedIssueText(pick.issue)}
      </blockquote>
    </figure>
  );
}
