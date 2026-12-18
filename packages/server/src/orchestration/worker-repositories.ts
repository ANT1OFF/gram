import {
  githubNameOf,
  parseRepoRemote,
  type Project,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { cloneUrlOf } from "../host/repos.ts";
import { originIdentityOfFolder } from "../persistence/project-origins.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";
import type { OrchestrationShape } from "./service/shape.ts";

/** The most repositories a machine's start names (`options.repositories`). */
export const MAX_START_REPOSITORIES = 8;

const GITHUB_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;

/**
 * GitHub's `owner/name` of the repository an origin identity (`cloneIdentityOf`'s) names, spelled
 * as the remote spells it, which is how a host names its clone of it; undefined for another host.
 */
export const githubNameOfIdentity = (identity: string | undefined): string | undefined => {
  const url = identity === undefined ? undefined : cloneUrlOf(identity);
  const remote = url === undefined ? undefined : parseRepoRemote(url);
  const name = remote === undefined || "error" in remote ? undefined : githubNameOf(remote);
  return name !== undefined && GITHUB_NAME.test(name) ? name : undefined;
};

/**
 * What a worker machine's start names as the repositories it is started for: the GitHub ones among
 * the worker's own (`names`, one per repository it works in, undefined for one not on GitHub), each
 * once. Undefined, and the start names none, when none is on GitHub or there are more than
 * `MAX_START_REPOSITORIES`: never a list cut short.
 */
export const startRepositories = (
  names: ReadonlyArray<string | undefined>,
): Effect.Effect<ReadonlyArray<string> | undefined> => {
  const seen = new Set<string>();
  const repositories: Array<string> = [];
  for (const name of names) {
    if (name === undefined || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    repositories.push(name);
  }
  if (repositories.length === 0) return Effect.succeed(undefined);
  if (repositories.length <= MAX_START_REPOSITORIES) return Effect.succeed(repositories);
  return Effect.logWarning(
    "a worker machine is started for no repositories: its worker works in more than a start names",
  ).pipe(
    Effect.annotateLogs({
      repositories: repositories.length,
      most: MAX_START_REPOSITORIES,
    }),
    Effect.as(undefined),
  );
};

const recordedOrFolderName = (project: Project) =>
  project.originIdentity !== undefined
    ? Effect.succeed(githubNameOfIdentity(project.originIdentity))
    : Effect.map(originIdentityOfFolder(project.repoRoot ?? project.root), (identity) =>
        githubNameOfIdentity(identity ?? undefined),
      );

/**
 * The GitHub name of each repository a spawn names (`pinRepos`' pins), undefined for one not on
 * GitHub. Only a project of the workspace's (`inWorkspace`) is named: an embedder's machine starts
 * before the user is asked about a repository outside it, whose name isn't told before they are.
 */
export const pinnedRepositories = (
  projects: ReadonlyArray<Project>,
  inWorkspace: ReadonlyArray<string>,
  pins: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string | undefined>> =>
  Effect.forEach(pins, (pin) => {
    const project = inWorkspace.includes(pin)
      ? projects.find((each) => each.id === pin)
      : undefined;
    return project === undefined ? Effect.succeed(undefined) : recordedOrFolderName(project);
  });

/**
 * The GitHub name of each repository a worker works in now, by the origin each of its worktrees
 * recorded as Gram made it; its own project's for a main worktree made before that was recorded.
 */
export const workerRepositories = (
  worker: Pick<Thread, "checkout" | "extraCheckouts" | "projectId">,
  projects: ReadonlyArray<Project>,
): ReadonlyArray<string | undefined> => [
  githubNameOfIdentity(
    worker.checkout.cloneIdentity ??
      projects.find((project) => project.id === worker.projectId)?.originIdentity,
  ),
  ...(worker.extraCheckouts ?? []).map((checkout) => githubNameOfIdentity(checkout.cloneIdentity)),
];

/**
 * A start's `repositories`, as `startRepositories` gives them, for a machine of the worker's own
 * (`own`, `exclusive` or `dedicated`): none for a shared one, which later workers bring others to.
 */
export const repositoriesOfStart = (
  repositories: Effect.Effect<ReadonlyArray<string | undefined>> | undefined,
  sharing: string,
): Effect.Effect<{ readonly repositories?: ReadonlyArray<string> }> =>
  repositories === undefined || sharing === "shared"
    ? Effect.succeed({})
    : Effect.map(Effect.flatMap(repositories, startRepositories), (named) =>
        named === undefined ? {} : { repositories: named },
      );

/**
 * The GitHub name of each repository a spawn names (`project` and `alsoIn`), by `pinRepos`, read
 * only when its machine starts; none when they can't be read.
 */
export const spawnRepositories = (
  deps: {
    readonly orchestration: Pick<OrchestrationShape, "pinRepos">;
    readonly store: Pick<ThreadStore["Service"], "getThread" | "getWorkspace" | "listProjects">;
  },
  caller: ThreadId,
  named: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<string | undefined>> =>
  deps.orchestration.pinRepos(caller, "spawn_worker", named).pipe(
    Effect.flatMap(({ pins }) =>
      Effect.gen(function* () {
        const { workspaceId } = yield* deps.store.getThread(caller);
        if (workspaceId === undefined) return [];
        const { workspace } = yield* deps.store.getWorkspace(workspaceId);
        return yield* pinnedRepositories(
          yield* deps.store.listProjects,
          workspace.projectIds,
          pins,
        );
      }),
    ),
    Effect.orElseSucceed((): ReadonlyArray<string | undefined> => []),
  );
