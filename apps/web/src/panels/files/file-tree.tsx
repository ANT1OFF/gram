import type { FsEntry, ThreadId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, GitBranch } from "lucide-react";
import {
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { useApi } from "@/api/context";
import { pathDragProps } from "@/composer/path-drag";
import { errorMessage } from "@/api/errors";
import { folderAccessDenial } from "@/api/folder-access";
import { FolderAccessRecovery } from "@/components/folder-access-recovery";
import { useLayoutSync } from "@/lib/effects";
import { cn } from "@/lib/utils";
import { Shimmer, Spinner } from "@/motion";

import { ActiveItem } from "./active-item";
import { useFilesAlone } from "./alone";
import { fileIcon } from "./file-icon";
import { useFilesStore } from "./files-store";
import { useFoldedRoots } from "./folded-roots";
import { filesProblem } from "./files-problem";
import { RootMatches, rootMatches, useRootNames } from "./root-matches";

export const filesQueryKey = (threadId: string, path: string, showHidden: boolean) =>
  ["fs.list", threadId, path, showHidden] as const;

const sortEntries = (entries: readonly FsEntry[]) =>
  entries.toSorted(
    (a, b) =>
      Number(b.kind === "dir") - Number(a.kind === "dir") ||
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );

const indent = (depth: number) => ({ paddingInlineStart: `${(depth - 1) * 12 + 6}px` });

/**
 * Moves focus between the visible items, in DOM order: ↑ / ↓, Home / End, → into an open folder's
 * first child, ← up to the parent. A row's own → / ← (open, close a folder) runs first.
 */
export function treeKeyDown(event: KeyboardEvent<HTMLUListElement>) {
  if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
  const current = document.activeElement;
  if (!(current instanceof HTMLElement) || current.getAttribute("role") !== "treeitem") return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const index = items.indexOf(current);
  let next: HTMLElement | null | undefined;
  switch (event.key) {
    case "ArrowDown":
      next = items[Math.min(index + 1, items.length - 1)];
      break;
    case "ArrowUp":
      next = items[Math.max(index - 1, 0)];
      break;
    case "Home":
      next = items[0];
      break;
    case "End":
      next = items.at(-1);
      break;
    case "ArrowRight":
      if (current.getAttribute("aria-expanded") === "true") {
        next = current.querySelector<HTMLElement>('[role="treeitem"]');
      }
      break;
    case "ArrowLeft":
      if (current.getAttribute("aria-expanded") !== "true") {
        next = current.parentElement?.closest<HTMLElement>('[role="treeitem"]');
      }
      break;
    default:
      return;
  }
  event.preventDefault();
  next?.focus();
}

/** One repository's root in a tree of several: its folder, name and branch, and its PR's chip. */
export interface TreeRoot {
  readonly path: string;
  readonly name: string;
  readonly branch: string | undefined;
  readonly chip?: ReactNode;
}

/**
 * The checkout as a lazily expanded tree: folders load when opened. With several `roots` (a thread
 * across repositories), each is a row of its own, open until folded, that loads and empties on its
 * own. One Tab stop; ↑ ↓ Home End move, → / ← open and close a folder or step into and out of it,
 * ⏎ opens a folder or previews a file. A filter lists the files of each of several `roots` by name,
 * past the folders opened, and so does one over a single root on a page without the app.
 */
export function FileTree({
  threadId,
  root,
  roots,
}: {
  threadId: ThreadId;
  root: string;
  roots?: readonly TreeRoot[] | undefined;
}) {
  const [active, setActive] = useState<string>();
  const treeRef = useRef<HTMLUListElement>(null);
  const filter = useFilesStore((s) => s.filter.trim().toLowerCase());
  const several = roots !== undefined && roots.length > 1;
  const byName = useFilesAlone() !== undefined && filter !== "" && !several;
  useRootNames(threadId, root, byName);

  // oxlint-disable-next-line react/exhaustive-deps -- runs after every render, as folders load lazily
  useLayoutEffect(() => {
    const tree = treeRef.current;
    if (!tree || tree.querySelector('[role="treeitem"][tabindex="0"]')) return;
    const first = tree.querySelector<HTMLElement>('[role="treeitem"]')?.dataset["path"];
    if (first !== undefined && first !== active) setActive(first);
  });

  return (
    <ActiveItem.Provider value={{ active, setActive }}>
      <ul
        ref={treeRef}
        role="tree"
        aria-label="Files"
        className="p-1 text-reading"
        onKeyDown={treeKeyDown}
      >
        {several ? (
          roots.map((each) => <RootRow key={each.path} threadId={threadId} root={each} />)
        ) : byName ? (
          <RootMatches threadId={threadId} root={root} filter={filter} />
        ) : (
          <TreeLevel threadId={threadId} path={root} depth={1} />
        )}
      </ul>
    </ActiveItem.Provider>
  );
}

function RootRow({ threadId, root }: { threadId: ThreadId; root: TreeRoot }) {
  const api = useApi();
  const showHidden = useFilesStore((s) => s.showHidden);
  const folded = useFoldedRoots((s) => s.byThread[threadId]?.includes(root.path) ?? false);
  const toggleRoot = useFoldedRoots((s) => s.toggle);
  const filter = useFilesStore((s) => s.filter.trim().toLowerCase());
  const byName = filter !== "";
  const names = useRootNames(threadId, root.path, byName);
  const listing = useQuery({
    queryKey: filesQueryKey(threadId, root.path, showHidden),
    queryFn: () => api.fsList(root.path, { threadId, showHidden }),
    retry: false,
  });
  const loading = byName ? names.isPending : listing.isPending;
  const count =
    byName && names.data !== undefined ? rootMatches(names.data.entries, filter).length : undefined;
  const { active, setActive } = useContext(ActiveItem);
  const toggle = () => toggleRoot(threadId, root.path);
  return (
    <li
      role="treeitem"
      aria-label={root.name}
      aria-level={1}
      aria-expanded={!folded}
      data-path={root.path}
      data-testid="files-root"
      data-root={root.name}
      tabIndex={active === root.path ? 0 : -1}
      className="group/row outline-none"
      onFocus={(event) => {
        if (event.target === event.currentTarget) setActive(root.path);
      }}
      onClick={(event) => {
        event.stopPropagation();
        toggle();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (
          event.key === "Enter" ||
          event.key === " " ||
          event.key === (folded ? "ArrowRight" : "ArrowLeft")
        ) {
          event.preventDefault();
          toggle();
        }
      }}
    >
      <div
        title={root.path}
        className="my-0.5 flex h-(--space-row) cursor-default items-center gap-1.5 rounded-md bg-surface-2 ps-1.5 pe-1.5 hover:bg-accent group-focus-visible/row:ring-2 group-focus-visible/row:ring-ring/50 phone:h-11"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-move-fast)",
            !folded && "rotate-90",
          )}
        />
        <span className="shrink-0 font-semibold">{root.name}</span>
        {root.branch !== undefined && (
          <span className="flex min-w-0 items-center gap-1 font-mono text-meta text-muted-foreground">
            <GitBranch aria-hidden className="size-icon-chip shrink-0" />
            <span className="truncate">{root.branch}</span>
          </span>
        )}
        <span className="ms-auto flex shrink-0 items-center gap-1.5">
          {loading && (
            <Spinner aria-label="Loading" className="size-icon-chip text-muted-foreground" />
          )}
          {count !== undefined && (
            <span
              data-testid="files-root-count"
              className="text-meta text-muted-foreground tabular-nums"
            >
              {count}
            </span>
          )}
          {root.chip}
        </span>
      </div>
      {!folded && (
        <ul role="group">
          {byName ? (
            <RootMatches threadId={threadId} root={root.path} name={root.name} filter={filter} />
          ) : (
            <TreeLevel threadId={threadId} path={root.path} depth={2} repoName={root.name} />
          )}
        </ul>
      )}
    </li>
  );
}

function TreeLevel({
  threadId,
  path,
  depth,
  repoName,
}: {
  threadId: ThreadId;
  path: string;
  depth: number;
  repoName?: string | undefined;
}) {
  const api = useApi();
  const showHidden = useFilesStore((s) => s.showHidden);
  const filter = useFilesStore((s) => s.filter.trim().toLowerCase());
  const query = useQuery({
    queryKey: filesQueryKey(threadId, path, showHidden),
    queryFn: () => api.fsList(path, { threadId, showHidden }),
    retry: false,
  });

  if (query.status === "pending") {
    return (
      <li role="none" className="py-1 text-meta text-muted-foreground" style={indent(depth + 1)}>
        <Shimmer>Loading…</Shimmer>
      </li>
    );
  }
  const denial = query.status === "error" ? folderAccessDenial(query.error) : undefined;
  if (denial) {
    return (
      <li role="none" style={indent(depth + 1)}>
        <FolderAccessRecovery
          denial={denial}
          message={errorMessage(query.error)}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </li>
    );
  }
  if (query.status === "error") {
    return (
      <li role="none" className="py-1 text-meta text-danger-text" style={indent(depth + 1)}>
        {filesProblem(query.error)}
      </li>
    );
  }
  const entries = sortEntries(query.data.entries).filter(
    (entry) => entry.kind === "dir" || !filter || entry.name.toLowerCase().includes(filter),
  );
  return (
    <>
      {entries.map((entry) => (
        <TreeRow key={entry.path} threadId={threadId} entry={entry} depth={depth} />
      ))}
      {entries.length === 0 && (
        <li role="none" className="py-1 text-meta text-muted-foreground" style={indent(depth + 1)}>
          {filter
            ? repoName === undefined
              ? "No matching files"
              : `No file names match “${filter}” in ${repoName}`
            : "Empty folder"}
        </li>
      )}
      {query.data.truncated && (
        <li role="none" className="py-1 text-meta text-muted-foreground" style={indent(depth + 1)}>
          More files not shown
        </li>
      )}
    </>
  );
}

function TreeRow({
  threadId,
  entry,
  depth,
}: {
  threadId: ThreadId;
  entry: FsEntry;
  depth: number;
}) {
  const isDir = entry.kind === "dir";
  const expanded = useFilesStore(
    (s) => s.byThread[threadId]?.expanded.includes(entry.path) ?? false,
  );
  const selected = useFilesStore((s) => s.byThread[threadId]?.selected === entry.path);
  const toggle = useFilesStore((s) => s.toggle);
  const select = useFilesStore((s) => s.select);
  const activate = () => (isDir ? toggle(threadId, entry.path) : select(threadId, entry.path));
  const { active, setActive } = useContext(ActiveItem);
  const { icon: Icon, tone } = fileIcon(entry.name, entry.kind, expanded);
  const row = useRef<HTMLDivElement>(null);
  useLayoutSync(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  return (
    <li
      role="treeitem"
      aria-label={entry.name}
      aria-level={depth}
      aria-expanded={isDir ? expanded : undefined}
      aria-selected={selected}
      data-path={entry.path}
      tabIndex={active === entry.path ? 0 : -1}
      className="group/row outline-none"
      {...pathDragProps({ threadId, path: entry.path, kind: isDir ? "dir" : "file" })}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setActive(entry.path);
      }}
      onClick={(event) => {
        event.stopPropagation();
        activate();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        } else if (isDir && event.key === (expanded ? "ArrowLeft" : "ArrowRight")) {
          event.preventDefault();
          toggle(threadId, entry.path);
        }
      }}
    >
      <div
        ref={row}
        title={entry.path}
        style={indent(depth)}
        className={cn(
          "flex h-(--space-row) cursor-default items-center gap-1.5 rounded-md pe-2 hover:bg-accent group-focus-visible/row:ring-2 group-focus-visible/row:ring-ring/50 phone:h-11",
          selected && "bg-accent text-foreground",
        )}
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-move-fast)",
            !isDir && "invisible",
            expanded && "rotate-90",
          )}
        />
        <Icon aria-hidden className={cn("size-icon-row shrink-0", tone)} />
        <span className="min-w-0 truncate">{entry.name}</span>
      </div>
      {isDir && expanded && (
        <ul role="group">
          <TreeLevel threadId={threadId} path={entry.path} depth={depth + 1} />
        </ul>
      )}
    </li>
  );
}
