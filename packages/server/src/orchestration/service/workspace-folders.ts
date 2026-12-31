import {
  sameValue,
  type HostId,
  type Project,
  type ProjectId,
  type ThreadId,
  type WorkspaceId,
  type WorkspaceState,
} from "@gram/contracts";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import { RemoteHosts } from "../../host/remote-hosts.ts";
import { samePath } from "@gram/git";
import { makeKeyedLock } from "../../git/keyed-lock.ts";
import type { OrchestrationKit } from "./kit.ts";

/**
 * The repositories a workspace's orchestrator reaches beside its home: `followMembership` after
 * they changed, `followOnMachine` once a machine is back that couldn't clone some while away.
 */
export const makeWorkspaceFolders = (kit: OrchestrationKit) => {
  const { store, findThread, runtimes, reload, checkouts } = kit;

  const membershipLock = makeKeyedLock<WorkspaceId>();

  const followMembership = (workspaceId: WorkspaceId, before: ReadonlyArray<ProjectId>) =>
    membershipLock.withLock(
      workspaceId,
      Effect.gen(function* () {
        const state = yield* store
          .getWorkspace(workspaceId)
          .pipe(Effect.orElseSucceed(() => undefined));
        const holder = state?.workspace.orchestratorThreadId;
        if (state === undefined || holder === undefined) return;
        yield* syncFolders(holder, before, state);
      }),
    );

  const followOnMachine = (hostId: HostId) =>
    Effect.gen(function* () {
      for (const { workspace, foldersBehind } of yield* store.listWorkspaces) {
        if (foldersBehind === undefined) continue;
        const holder = workspace.orchestratorThreadId;
        const thread = holder === undefined ? undefined : yield* findThread(holder);
        if (thread?.checkout.hostId !== hostId) continue;
        yield* followMembership(workspace.id, foldersBehind);
      }
    });

  const foldersFor = (hostId: HostId | undefined, projects: ReadonlyArray<Project>) =>
    hostId === undefined
      ? Effect.succeed(projects.map((project) => project.root))
      : Effect.forEach(projects, (project) =>
          checkouts.prepare({ kind: "current", hostId }, [], project.root).pipe(
            Effect.map((clone) => [clone.path]),
            Effect.catch((error) =>
              Effect.logWarning("an orchestrator's machine couldn't clone a project").pipe(
                Effect.annotateLogs({ project: project.name, reason: error.message }),
                Effect.as<Array<string>>([]),
              ),
            ),
          ),
        ).pipe(Effect.map((folders) => folders.flat()));

  const syncFolders = (holder: ThreadId, before: ReadonlyArray<ProjectId>, state: WorkspaceState) =>
    Effect.gen(function* () {
      const { projectIds, homeProjectId } = state.workspace;
      const all = yield* store.listProjects;
      const hostId = (yield* findThread(holder))?.checkout.hostId;
      if (hostId !== undefined) {
        const others = all.filter(
          (project) => projectIds.includes(project.id) && project.id !== homeProjectId,
        );
        const cloned = yield* foldersFor(hostId, others);
        const whole = cloned.length === others.length;
        const had = (yield* findThread(holder))?.additionalDirectories ?? [];
        const since = state.foldersBehind ?? before;
        const lost = since.some((id) => !projectIds.includes(id));
        const folders = whole || lost ? cloned : Arr.dedupe([...had, ...cloned]);
        if (!sameValue(had, folders)) {
          yield* runtimes
            .updateThread(holder, (thread) => ({ ...thread, additionalDirectories: folders }))
            .pipe(Effect.ignore);
          yield* reload(holder);
        }
        yield* store
          .updateWorkspace(state.workspace.id, ({ foldersBehind: _behind, ...current }) =>
            whole && sameValue(current.workspace.projectIds, projectIds)
              ? current
              : { ...current, foldersBehind: whole || lost ? projectIds : since },
          )
          .pipe(Effect.ignore);
        return;
      }
      const left = all
        .filter((project) => before.includes(project.id) && !projectIds.includes(project.id))
        .map((project) => project.root);
      if (left.length > 0) {
        yield* runtimes
          .updateThread(holder, (thread) => ({
            ...thread,
            additionalDirectories: (thread.additionalDirectories ?? []).filter(
              (folder) => !left.some((root) => samePath(root, folder)),
            ),
          }))
          .pipe(Effect.ignore);
      }
      const roots = all
        .filter((project) => projectIds.includes(project.id) && project.id !== homeProjectId)
        .map((project) => project.root);
      yield* runtimes.addDirectories(holder, roots).pipe(Effect.ignore);
      yield* reload(holder);
    });

  return { followMembership, followOnMachine, foldersFor };
};

/** Runs `follow` for each machine that comes online, in `following`. */
export const followMachinesBack = (
  kit: OrchestrationKit,
  following: FiberSet.FiberSet,
  follow: (hostId: HostId) => Effect.Effect<void, unknown>,
) =>
  Effect.gen(function* () {
    const remote = yield* Effect.serviceOption(RemoteHosts);
    if (Option.isSome(remote)) {
      const hosts = remote.value;
      const runFork = yield* FiberSet.runtime(following)();
      let online: ReadonlyMap<HostId, number> = new Map();
      const look = () => {
        const now = new Map(
          kit
            .joinedMachines(Number.POSITIVE_INFINITY)
            .flatMap(({ id, onlineSince }) =>
              onlineSince === undefined ? [] : [[id, onlineSince] as const],
            ),
        );
        const back = [...now].filter(([id, since]) => online.get(id) !== since);
        online = now;
        for (const [id] of back) runFork(Effect.ignore(follow(id)));
      };
      const unwatch = hosts.watch(look);
      yield* Effect.addFinalizer(() => Effect.sync(unwatch));
      look();
    }
  });
