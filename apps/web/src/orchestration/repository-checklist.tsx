import type { Project, ProjectId, RepositoryCandidate } from "@gram/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderGit2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { FormError } from "@/components/form-error";
import { folderPlace } from "@/new-thread/path";
import { useHome } from "@/new-thread/use-folder";

/**
 * The rows a workspace's repository list shows: each candidate once, and before them a picked
 * project the candidates leave out (a plain folder an older workspace was given), so it can be
 * unticked.
 */
export const checklistRows = (
  candidates: readonly RepositoryCandidate[],
  projects: readonly Project[],
  picked: readonly ProjectId[],
): RepositoryCandidate[] => {
  const registered = new Map(projects.map((project) => [project.root, project]));
  const reconciled = candidates.map((candidate) => {
    const project = registered.get(candidate.root);
    return project === undefined ? candidate : { ...candidate, projectId: project.id };
  });
  const listed = new Set(reconciled.flatMap((each) => each.projectId ?? []));
  const extra = projects
    .filter((project) => picked.includes(project.id) && !listed.has(project.id))
    .map((project) => ({ name: project.name, root: project.root, projectId: project.id }));
  return [...extra, ...reconciled];
};

/** From how many rows a searchable checklist offers its filter. */
export const FILTER_FROM = 8;

/** The rows whose name or folder holds `query`, ignoring case. */
export const filterRows = (rows: readonly RepositoryCandidate[], query: string) => {
  const wanted = query.trim().toLowerCase();
  return wanted === ""
    ? rows
    : rows.filter(
        (repo) =>
          repo.name.toLowerCase().includes(wanted) || repo.root.toLowerCase().includes(wanted),
      );
};

/**
 * A workspace's repositories as checkboxes: the known ones, then every repository found directly in
 * the default folder and the clone folder. Ticking one Gram doesn't know yet adds it first. A
 * searchable one with many rows offers a filter above them.
 */
export function RepositoryChecklist({
  projects,
  picked,
  onToggle,
  onPendingChange,
  testId,
  autofocus = false,
  className,
  empty,
  hidePicked = false,
  searchable = false,
}: {
  projects: readonly Project[];
  picked: readonly ProjectId[];
  onToggle: (projectId: ProjectId, included: boolean) => void;
  onPendingChange?: ((pending: boolean) => void) | undefined;
  testId?: string | undefined;
  /** Whether the first box takes the step's focus. */
  autofocus?: boolean;
  className?: string | undefined;
  /** Shown when there is nothing to list. */
  empty: ReactNode;
  /** Lists only what isn't picked, for a form that shows its picks on their own. */
  hidePicked?: boolean;
  /** Offers a filter over the rows from `FILTER_FROM` of them, focused as it mounts. */
  searchable?: boolean;
}) {
  const home = useHome();
  const api = useApi();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["projects", "repositories"],
    queryFn: () => api.listRepositories(),
  });
  const [adding, setAdding] = useState<string>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  useEffect(() => onPendingChange?.(adding !== undefined), [adding, onPendingChange]);

  const all = checklistRows(data?.repos ?? [], projects, picked);
  const listed = hidePicked
    ? all.filter((repo) => repo.projectId === undefined || !picked.includes(repo.projectId))
    : all;
  const filtering = searchable && listed.length >= FILTER_FROM;
  const rows = filtering ? filterRows(listed, query) : listed;

  const add = (root: string) => {
    if (adding !== undefined) return;
    setAdding(root);
    setError(undefined);
    api
      .addProject(root)
      .then(async (project) => {
        await queryClient.invalidateQueries({ queryKey: ["projects"] });
        onToggle(project.id, true);
      })
      .catch((e: unknown) => setError(errorMessage(e)))
      .finally(() => setAdding(undefined));
  };

  if (data === undefined) return null;
  if (listed.length === 0) return empty;
  return (
    <>
      {filtering && (
        <input
          type="search"
          aria-label="Filter repositories"
          placeholder={`Filter ${listed.length} repositories`}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          className="h-7 w-full max-w-sm rounded-md border border-input bg-transparent px-2 text-meta outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {rows.length === 0 ? (
        <p className="px-1 text-meta text-muted-foreground">No repository matches “{query}”.</p>
      ) : (
        <ul data-testid={testId} className={className}>
          {rows.map((repo, i) => (
            <li key={repo.projectId ?? repo.root}>
              <label
                title={repo.root}
                className="flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 hover:bg-accent/30"
              >
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  {...(autofocus && i === 0 ? { "data-autofocus": true } : {})}
                  checked={repo.projectId !== undefined && picked.includes(repo.projectId)}
                  disabled={adding === repo.root}
                  onChange={(event) => {
                    const included = event.target.checked;
                    if (repo.projectId !== undefined) onToggle(repo.projectId, included);
                    else if (included) add(repo.root);
                  }}
                />
                <FolderGit2 aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
                <span className="shrink-0">{repo.name}</span>
                <span className="min-w-0 truncate font-mono text-meta text-muted-foreground">
                  {folderPlace(repo.root, home)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {error !== undefined && <FormError message={error} />}
    </>
  );
}
