import {
  AppToolError,
  checkoutRoots,
  effectiveCheckout,
  hostOf,
  isCredentialPath,
  isLocalHost,
  pathName,
  splitPreviewTarget,
  type QuestionChoice,
  type Thread,
  type ThreadId,
  isSharedWorkspaceId,
  WorkspaceId,
} from "@gram/contracts";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import { readdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { expandHome } from "../fs/folders.ts";
import { machineNames } from "../host/machine-name.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { SharedFolders, type SharedPlaces } from "../shared/shared-folders.ts";
import { ServerConfig } from "../config.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { REMOTE_PART_DEADLINE } from "../embedding/reply-files.ts";
import { copyFromMachine, type PlacedMachine, SHARED_QUOTA } from "./brought.ts";
import {
  claimBatch,
  commitBatch,
  type CopyBatch,
  discardBatch,
  newCopyBatch,
  reclaimStages,
  settleUnclaimed,
  stagedIn,
} from "./copy-batch.ts";
import { confinedPath, confineQuestionVisuals, MockRefused } from "./mocks.ts";

export {
  BROUGHT_BYTES_MAX,
  BROUGHT_FILES_MAX,
  copyFromMachine,
  type PlacedMachine,
} from "./brought.ts";

/** Where in a workspace's shared folder what is brought from a machine goes. */
export const BROUGHT_FOLDER = "attachments";

const refuse = (message: string) => new MockRefused({ message });

/**
 * Where a thread's files are, as this machine reads them, for a question's references and
 * `show_mock`: its own folders on its machine, the workspace's shared folder, and the machine
 * itself when it isn't this one.
 */
export interface ThreadPlaces {
  /** The thread's own folders, as its machine has them. */
  readonly roots: ReadonlyArray<string>;
  readonly shared: SharedPlaces | undefined;
  /** Absent for a thread on this machine; a refusal for one whose machine can't be read now. */
  readonly machine: PlacedMachine | string | undefined;
  /** The deployment's secret places as configured, resolved at each check: never read. */
  readonly secrets: ReadonlyArray<string>;
}

type Want = "file" | "dir";

/** `path`, when it names the thread's shared folder on its own machine, as this machine has it. */
export const sharedHere = (path: string, shared: SharedPlaces | undefined): string | undefined => {
  if (shared === undefined) return undefined;
  const expanded = expandHome(path.trim());
  if (!isAbsolute(expanded)) return undefined;
  if (expanded === shared.here || isStrictlyInside(shared.here, expanded)) return expanded;
  if (shared.there === undefined) return undefined;
  if (expanded === shared.there) return shared.here;
  return isStrictlyInside(shared.there, expanded)
    ? join(shared.here, relative(shared.there, expanded))
    : undefined;
};

/** The folders this machine reads a thread's files from: on another machine, only the shared one. */
export const localRoots = (places: ThreadPlaces): ReadonlyArray<string> => [
  ...(places.machine === undefined ? places.roots : []),
  ...(places.shared === undefined ? [] : [places.shared.here]),
];

/**
 * `input` as a path this machine can read, for a question's reference or a mock: inside the
 * thread's folders here, or its shared folder, or, for a thread on another machine, copied from
 * there into the workspace's shared folder (`attachments/`), so it opens from any device and after
 * the worktree is gone. A page or a mock's `mock.json` brings its whole folder, so the page's own
 * files come with it. Refused, in words the agent can act on, for a path outside the thread's
 * folders, or one that may hold credentials.
 */
export const placedPath = (
  places: ThreadPlaces,
  input: string,
  want: Want = "file",
  batch?: CopyBatch,
): Effect.Effect<string, MockRefused> =>
  Effect.gen(function* () {
    const shared = places.shared;
    const here = sharedHere(input, shared);
    if (here !== undefined && shared !== undefined) {
      if (shared.there !== undefined) yield* shared.inStep;
      return yield* confinedPath(here, [shared.here], want, places.secrets);
    }
    const machine = places.machine;
    if (machine === undefined) {
      return yield* confinedPath(input, localRoots(places), want, places.secrets);
    }
    if (typeof machine === "string") return yield* refuse(machine);
    const name = pathName(input) || input.trim();
    const remote = yield* machine.reads.scope(input, places.roots).pipe(
      Effect.mapError((error) =>
        error._tag === "NotFound"
          ? refuse(`${name} doesn't exist on ${machine.name}`)
          : refuse(
              `${name} is outside this thread's folders: show pictures and mocks from its own worktree or repo, or the shared folder`,
            ),
      ),
      Effect.timeoutOrElse({
        duration: REMOTE_PART_DEADLINE,
        orElse: () =>
          Effect.fail(refuse(`${machine.name} didn't answer about ${name} in time; try again`)),
      }),
    );
    if (isCredentialPath(remote)) return yield* refuse(`${name} may hold credentials`);
    if (places.shared === undefined) {
      return yield* refuse(
        `${name} is on ${machine.name}, and this thread has no shared folder to bring it here through`,
      );
    }
    const local = yield* copyFromMachine(
      machine,
      remote,
      places.roots,
      want,
      { root: places.shared.here, folder: BROUGHT_FOLDER, quota: SHARED_QUOTA },
      batch,
    );
    yield* confinedPath(stagedIn(batch, local), [places.shared.here], want, places.secrets);
    batch?.placed.push({ path: local, want });
    return local;
  });

/** `placedPath` for a page with an optional `#board`, which is kept. */
export const placedTarget = (places: ThreadPlaces, target: string) => {
  const { path, board } = splitPreviewTarget(target);
  return placedPath(places, path).pipe(
    Effect.map((page) => (board === undefined ? page : `${page}#${board}`)),
  );
};

/**
 * How this server places a thread's files, from the services it runs with: the worker hosts for a
 * thread on another machine, and the shared folders. Without them a thread elsewhere is refused.
 */
export const threadPlacesHere: Effect.Effect<
  (thread: Thread) => Effect.Effect<ThreadPlaces>,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const hosts = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
  const sharedFolders = Option.getOrUndefined(yield* Effect.serviceOption(SharedFolders));
  const nameOf = yield* machineNames;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const secrets = config?.secretPaths ?? [];
  if (config !== undefined) {
    const startedAt = Date.now();
    yield* Effect.forkScoped(reclaimAllStages(join(config.dataDir, "shared"), startedAt));
  }
  return (thread) =>
    Effect.gen(function* () {
      const roots = checkoutRoots(thread);
      const shared =
        sharedFolders === undefined ? undefined : yield* sharedFolders.placesOf(thread);
      const checkout = effectiveCheckout(thread);
      if (isLocalHost(checkout)) return { roots, shared, machine: undefined, secrets };
      const name = nameOf(hostOf(checkout));
      if (hosts === undefined) {
        return {
          roots,
          shared,
          secrets,
          machine: `This thread's files are on ${name}, which can't be read from here`,
        };
      }
      const machine = yield* hosts.get(hostOf(checkout)).pipe(
        Effect.map((host): PlacedMachine | string =>
          host.reads === undefined
            ? `gram-host on ${name} is older than this Gram, so its files can't be read from here. Update it (Settings → Machines, or rerun its install command there).`
            : { id: hostOf(checkout), name, reads: host.reads, files: host.files },
        ),
        Effect.orElseSucceed(
          () => `This thread's files are on ${name}, which can't be reached now`,
        ),
      );
      return { roots, shared, machine, secrets };
    });
});

/**
 * Removes every stage under each workspace's `attachments/` in `sharedRoot` made before
 * `startedAt`, when the server started: what a run before it left, never a request of this one's.
 */
export const reclaimAllStages = (sharedRoot: string, startedAt: number): Effect.Effect<void> =>
  Effect.promise(async () => {
    const workspaces = await readdir(sharedRoot, { withFileTypes: true }).catch(() => []);
    for (const workspace of workspaces) {
      if (workspace.isDirectory()) {
        await reclaimStages(
          join(sharedRoot, workspace.name, BROUGHT_FOLDER),
          Date.now() - startedAt,
        );
      }
    }
  });

/** How many copies of other machines' pages `keepNewest` keeps for previews. */
export const REMOTE_PREVIEWS_KEPT = 32;

/** Removes all but the `kept` most recently made folders in `base`; never fails. */
export const keepNewest = (
  base: string,
  kept: number = REMOTE_PREVIEWS_KEPT,
): Effect.Effect<void> =>
  Effect.promise(async () => {
    const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
    const folders = await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const path = join(base, entry.name);
          const info = await stat(path).catch(() => undefined);
          return { path, at: info?.mtimeMs ?? 0 };
        }),
    );
    const old = folders.toSorted((a, b) => b.at - a.at).slice(kept);
    await Promise.all(
      old.map(({ path }) => rm(path, { recursive: true, force: true }).catch(() => undefined)),
    );
  });

const hasVisuals = (option: QuestionChoice): boolean =>
  option.image !== undefined || option.preview !== undefined;

/**
 * One request's copies, all or nothing: `stage` places what the request names, its copies staged
 * in one batch, while the request may still be cancelled; a cancellation or failure there removes
 * the stage. Then, without interruption, so a cancelled call waits for it: the batch is published
 * with one rename, each published path checked again where it now is, and `record` run, such as a
 * question written down. Once `record` succeeds and `kept` accepts it, the batch is the saved
 * question's (`claimBatch`) and nothing removes it. When `record` fails or isn't accepted, the
 * batch is removed only if no saved question names it (`named`), since one may have been saved
 * before the failure. Nothing an earlier card opens is ever replaced.
 */
export const inCopyBatch = <A, E, B, F>(
  places: ThreadPlaces,
  stage: (batch: CopyBatch | undefined) => Effect.Effect<A, E>,
  record: (staged: A, batch: CopyBatch | undefined) => Effect.Effect<B, F>,
  kept: (recorded: B) => boolean = () => true,
  named: (published: string) => Effect.Effect<boolean> = () => Effect.succeed(false),
): Effect.Effect<B, E | F | MockRefused> =>
  Effect.suspend(() => {
    const batch =
      places.shared === undefined ? undefined : newCopyBatch(places.shared.here, BROUGHT_FOLDER);
    if (batch === undefined) {
      return Effect.flatMap(stage(undefined), (staged) => record(staged, undefined));
    }
    const settle = Effect.flatMap(named(batch.final), (saved) =>
      saved ? claimBatch(batch) : discardBatch(batch),
    );
    const publish = (staged: A) =>
      Effect.gen(function* () {
        yield* commitBatch(batch);
        for (const placed of batch.placed) {
          yield* confinedPath(placed.path, [batch.root], placed.want, places.secrets).pipe(
            Effect.onError(() => discardBatch(batch)),
          );
        }
        const recorded = yield* record(staged, batch).pipe(Effect.onError(() => settle));
        yield* kept(recorded) ? claimBatch(batch) : settle;
        return recorded;
      }).pipe(Effect.uninterruptible);
    return stage(batch).pipe(
      Effect.onError(() => discardBatch(batch)),
      Effect.flatMap(publish),
    );
  });

/**
 * `ask_user`'s and `ask_question`'s visuals and references placed for the thread that asks
 * (`confineQuestionVisuals` over `placedPath`), then the question recorded with them by `record`,
 * all in one `inCopyBatch`; a question with none is recorded as it is. `named` says whether a
 * saved question of the workspace names a published batch. A refusal is the tool's.
 */
export const placedQuestion =
  (
    store: Pick<ThreadStoreShape, "getThread">,
    placesOf: (thread: Thread) => Effect.Effect<ThreadPlaces>,
    named: (workspaceId: WorkspaceId, published: string) => Effect.Effect<boolean> = () =>
      Effect.succeed(false),
  ) =>
  <
    I extends {
      readonly options?: ReadonlyArray<QuestionChoice> | undefined;
      readonly mock?: string | undefined;
      readonly refs?: ReadonlyArray<string> | undefined;
    },
    B,
    F,
  >(
    tool: string,
    caller: ThreadId,
    input: I,
    record: (confined: I) => Effect.Effect<B, F>,
    kept?: (recorded: B) => boolean,
  ) =>
    Effect.gen(function* () {
      if (
        input.mock === undefined &&
        input.refs === undefined &&
        !(input.options ?? []).some(hasVisuals)
      )
        return yield* record(input);
      const thread = yield* store
        .getThread(caller)
        .pipe(Effect.mapError(() => new AppToolError({ tool, message: "unknown thread" })));
      const places = yield* placesOf(thread);
      return yield* inCopyBatch(
        places,
        (batch) =>
          confineQuestionVisuals(input, (path, want) => placedPath(places, path, want, batch)),
        (confined) => record(confined),
        kept,
        (published) =>
          thread.workspaceId === undefined
            ? Effect.succeed(false)
            : named(thread.workspaceId, published),
      );
    }).pipe(
      Effect.catchIf(
        (error): error is MockRefused => error instanceof MockRefused,
        (refused) => Effect.fail(new AppToolError({ tool, message: refused.message })),
      ),
    );

/**
 * `placedQuestion`, with every published copy batch a run before this one left unclaimed settled
 * in the background (`settleUnclaimed`): claimed when a saved question names it, removed when none
 * does. Only batches marked before the server started are settled.
 */
export const questionPlacing = (
  store: Pick<ThreadStoreShape, "getThread">,
  placesOf: (thread: Thread) => Effect.Effect<ThreadPlaces>,
  named: (workspaceId: WorkspaceId, published: string) => Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    if (config !== undefined) {
      const startedAt = Date.now();
      const sharedRoot = join(config.dataDir, "shared");
      const settle = Effect.gen(function* () {
        const workspaces = yield* Effect.promise(() =>
          readdir(sharedRoot, { withFileTypes: true }).catch(() => []),
        );
        for (const workspace of workspaces) {
          if (!workspace.isDirectory() || !isSharedWorkspaceId(workspace.name)) continue;
          const workspaceId = WorkspaceId.make(workspace.name);
          yield* settleUnclaimed(
            join(sharedRoot, workspace.name, BROUGHT_FOLDER),
            (published) => named(workspaceId, published),
            startedAt,
          );
        }
      });
      yield* Effect.forkScoped(settle);
    }
    return placedQuestion(store, placesOf, named);
  });
