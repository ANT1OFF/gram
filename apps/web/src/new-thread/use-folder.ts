import type { FolderEntry, FolderListing, HostFolderChecked, HostId } from "@gram/contracts";
import { useQuery } from "@tanstack/react-query";

import { useApi } from "@/api/context";
import { useLaunchChecks } from "@/launch-checks/use-launch-checks";
import type { Api } from "@/api/types";
import { useDebounced } from "@/lib/timers";

import { folderProblem, type FolderProblem } from "./fs-errors";
import { baseName, splitForCompletion } from "./path";

/** `fs.browse` lists a folder only when its path ends in a separator. */
export const withTrailingSlash = (path: string): string =>
  path === "" || /[\\/]$/.test(path) ? path : `${path}/`;

const browsing = (api: Api, hostId: HostId | undefined) =>
  hostId === undefined
    ? {
        key: ["fs.browse"] as const,
        browse: (path: string, limit?: number) => api.browse(path, limit),
      }
    : {
        key: ["fs.browseOn", hostId] as const,
        browse: (path: string, limit?: number) => api.browseOn(hostId, path, limit),
      };

/** `browsing` as a hook. */
export function useBrowsing(hostId?: HostId) {
  return browsing(useApi(), hostId);
}

export type FolderStatus =
  | { state: "empty" }
  | { state: "checking" }
  | { state: "valid"; folder: FolderListing }
  | { state: "invalid"; problem: FolderProblem };

/**
 * Whether `path` is one of `projects`, on a server whose own disk is not browsed: a headless server
 * people sign in to refuses `fs.browse`, and runs a thread on a machine, from the project it filed.
 */
export function projectFolderStatus(
  path: string,
  projects: ReadonlyArray<{ readonly root: string }>,
): FolderStatus {
  const trimmed = path.trim();
  if (trimmed === "") return { state: "empty" };
  const project = projects.find((each) => each.root === trimmed);
  if (project === undefined)
    return {
      state: "invalid",
      problem: {
        kind: "notFound",
        message: "Pick one of the projects: this server doesn't browse its own folders.",
      },
    };
  return { state: "valid", folder: { path: project.root, entries: [], truncated: false } };
}

/**
 * The folder a new thread opens on: what was picked, else the default, else the project used last.
 * A default a headless server has no project for is passed over: nothing could start there.
 */
export const openingFolder = (
  picked: string | undefined,
  defaultFolder: string | undefined,
  projects: ReadonlyArray<{ readonly root: string }>,
  headless: boolean,
): string => {
  const usable =
    headless && !projects.some((each) => each.root === defaultFolder) ? undefined : defaultFolder;
  return picked ?? usable ?? projects[0]?.root ?? "";
};

/**
 * Where a new thread starts, and whether it can: a real, readable folder here, or on a headless
 * server, whose own disk is never browsed, one of its `projects`.
 */
export function useStartFolder(
  picked: string | undefined,
  defaultFolder: string | undefined,
  projects: ReadonlyArray<{ readonly root: string }>,
): readonly [path: string, status: FolderStatus] {
  const headless = useLaunchChecks().checks?.headless === true;
  const path = openingFolder(picked, defaultFolder, projects, headless);
  const browsed = useFolderStatus(headless ? "" : path);
  return [path, headless ? projectFolderStatus(path, projects) : browsed];
}

/** Whether `path` is a real, readable folder, checked as the user types. */
export function useFolderStatus(path: string, debounceMs = 200): FolderStatus {
  const api = useApi();
  const trimmed = path.trim();
  const debounced = withTrailingSlash(useDebounced(trimmed, debounceMs));
  const query = useQuery({
    queryKey: ["fs.browse", debounced],
    queryFn: () => api.browse(debounced),
    enabled: debounced !== "",
    retry: false,
    staleTime: 5_000,
  });
  if (trimmed === "") return { state: "empty" };
  if (debounced !== withTrailingSlash(trimmed) || query.status === "pending") {
    return { state: "checking" };
  }
  if (query.status === "error") return { state: "invalid", problem: folderProblem(query.error) };
  return { state: "valid", folder: query.data };
}

/**
 * Folders completing `prefix` (`fs.browse` on a path without a trailing separator filters its
 * parent). While a newer prefix in the same folder loads, the previous results are narrowed locally
 * so the list doesn't flicker.
 */
export function useCompletions(
  prefix: string,
  enabled: boolean,
  debounceMs = 120,
  hostId?: HostId,
): readonly FolderEntry[] {
  const { key, browse } = useBrowsing(hostId);
  const debounced = useDebounced(prefix, debounceMs);
  const query = useQuery({
    queryKey: [...key, debounced],
    queryFn: () => browse(debounced),
    enabled: enabled && debounced.trim() !== "",
    retry: false,
    staleTime: 5_000,
    placeholderData: (previous) => previous,
  });
  if (!enabled || prefix.trim() === "" || !query.data) return [];
  const current = splitForCompletion(prefix);
  if (splitForCompletion(debounced).dir !== current.dir) return [];
  const leaf = current.leaf.toLowerCase();
  return query.data.entries.filter((entry) => entry.name.toLowerCase().startsWith(leaf));
}

/**
 * The user's home folder (on `hostId`, else here), from listing `~/`, for showing it as `~`. On
 * `hostId`, a refusal (a person who may not list that machine's folders) is kept as no home, so
 * each page that shows the path does not ask again.
 */
export function useHome(hostId?: HostId): string | undefined {
  const { browse } = useBrowsing(hostId);
  const { data } = useQuery({
    queryKey: hostId === undefined ? ["fs.home"] : ["fs.home", hostId],
    queryFn: async () =>
      hostId === undefined
        ? (await browse("~/", 1)).path
        : ((await browse("~/", 1).catch(() => null))?.path ?? null),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return data ?? undefined;
}

/**
 * Whether a listed folder is itself a git repo. Listings only flag their entries, so this looks the
 * folder up in its parent by name.
 */
export function useIsGitRepo(
  folder: FolderListing | undefined,
  hostId?: HostId,
): boolean | undefined {
  const { key, browse } = useBrowsing(hostId);
  const probe = folder?.parent
    ? `${withTrailingSlash(folder.parent)}${baseName(folder.path)}`
    : undefined;
  const { data } = useQuery({
    queryKey: [...key, probe],
    queryFn: () => browse(probe!),
    enabled: probe !== undefined,
    retry: false,
    staleTime: 5_000,
  });
  return data?.entries.find((entry) => entry.path === folder?.path)?.isGitRepo;
}

export type MachineFolderStatus =
  | { state: "empty" }
  | { state: "checking" }
  | { state: "valid"; folder: HostFolderChecked }
  | { state: "invalid"; problem: FolderProblem };

/**
 * Whether a one-off thread may run in `path` on the joined machine `hostId`, checked there by its
 * host as the user types: the real folder and its branch, or why not.
 */
export function useMachineFolderStatus(
  hostId: HostId | undefined,
  path: string,
  debounceMs = 200,
): MachineFolderStatus {
  const api = useApi();
  const trimmed = path.trim();
  const debounced = useDebounced(trimmed, debounceMs);
  const query = useQuery({
    queryKey: ["machines.folders.check", hostId, debounced],
    queryFn: () => api.checkFolderOn(hostId!, debounced),
    enabled: hostId !== undefined && debounced !== "",
    retry: false,
    staleTime: 5_000,
  });
  if (hostId === undefined || trimmed === "") return { state: "empty" };
  if (debounced !== trimmed || query.status === "pending") return { state: "checking" };
  if (query.status === "error") return { state: "invalid", problem: folderProblem(query.error) };
  return { state: "valid", folder: query.data };
}
