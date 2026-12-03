import type { ThreadId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { pathDragProps } from "@/composer/path-drag";
import { cn } from "@/lib/utils";

import { fileIcon } from "./file-icon";
import { useFilesStore } from "./files-store";

const SHOWN = 50;

const indent = { paddingInlineStart: "18px" };

/** Every file and folder under `root`, for a filter that looks past the folders the tree opened. */
export const useRootNames = (root: string, enabled: boolean) => {
  const api = useApi();
  return useQuery({
    queryKey: ["fs.files", root] as const,
    queryFn: () => api.fsFiles({ path: root }),
    enabled,
    retry: false,
  });
};

/** The files under `root` whose name has `filter` in it, by their path in it. */
export const rootMatches = (
  entries: readonly { readonly path: string; readonly kind: string }[],
  filter: string,
): readonly string[] =>
  entries
    .filter(
      (entry) =>
        entry.kind === "file" &&
        (entry.path.split("/").at(-1) ?? "").toLowerCase().includes(filter),
    )
    .map((entry) => entry.path);

/**
 * A repository's root while the tree is filtered: the files whose names match, by their path, each
 * opening its preview; "No file names match" on its own row when none does, and a loading row
 * while its names come.
 */
export function RootMatches({
  threadId,
  root,
  name,
  filter,
}: {
  threadId: ThreadId;
  root: string;
  name: string;
  filter: string;
}) {
  const query = useRootNames(root, true);
  const select = useFilesStore((s) => s.select);
  const selected = useFilesStore((s) => s.byThread[threadId]?.selected);
  if (query.status === "pending") {
    return (
      <li
        role="none"
        data-testid="files-root-loading"
        className="flex flex-col gap-2 py-2"
        style={indent}
      >
        <span className="h-2.5 w-36 rounded-full bg-muted" />
        <span className="h-2.5 w-24 rounded-full bg-muted" />
      </li>
    );
  }
  const matches = query.status === "error" ? [] : rootMatches(query.data.entries, filter);
  if (matches.length === 0) {
    return (
      <li role="none" className="py-1 text-meta text-muted-foreground" style={indent}>
        No file names match “{filter}” in {name}
      </li>
    );
  }
  return (
    <>
      {matches.slice(0, SHOWN).map((path) => {
        const full = `${root}/${path}`;
        const cut = path.lastIndexOf("/");
        const file = path.slice(cut + 1);
        const { icon: Icon, tone } = fileIcon(file, "file", false);
        return (
          <li
            key={path}
            role="treeitem"
            aria-label={path}
            aria-level={2}
            aria-selected={selected === full}
            data-path={full}
            tabIndex={-1}
            className="group/row outline-none"
            {...pathDragProps({ threadId, path: full, kind: "file" })}
            onClick={(event) => {
              event.stopPropagation();
              select(threadId, full);
            }}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              select(threadId, full);
            }}
          >
            <div
              title={full}
              style={indent}
              className={cn(
                "flex h-(--space-row) cursor-default items-center gap-1.5 rounded-md pe-2 hover:bg-accent group-focus-visible/row:ring-2 group-focus-visible/row:ring-ring/50 phone:h-11",
                selected === full && "bg-accent text-foreground",
              )}
            >
              <Icon aria-hidden className={cn("size-icon-row shrink-0", tone)} />
              <span className="min-w-0 truncate">
                {cut >= 0 && (
                  <span className="text-muted-foreground">{path.slice(0, cut + 1)}</span>
                )}
                {file}
              </span>
            </div>
          </li>
        );
      })}
      {matches.length > SHOWN && (
        <li role="none" className="py-1 text-meta text-muted-foreground" style={indent}>
          {matches.length - SHOWN} more
        </li>
      )}
    </>
  );
}
