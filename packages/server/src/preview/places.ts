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
} from "@gram/contracts";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { readdir, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { expandHome } from "../fs/folders.ts";
import { machineNames } from "../host/machine-name.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { SharedFolders, type SharedPlaces } from "../shared/shared-folders.ts";
import { ServerConfig } from "../config.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import {
  copyFromMachine,
  type MadeCopy,
  type PlacedMachine,
  SHARED_QUOTA,
  keepCopies,
  stagedPathOf,
  takeBackCopies,
} from "./brought.ts";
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
  made?: Array<MadeCopy>,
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
    const remote = yield* machine.reads
      .scope(input, places.roots)
      .pipe(
        Effect.mapError((error) =>
          error._tag === "NotFound"
            ? refuse(`${name} doesn't exist on ${machine.name}`)
            : refuse(
                `${name} is outside this thread's folders: show pictures and mocks from its own worktree or repo, or the shared folder`,
              ),
        ),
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
      made,
    );
    const staged = made?.findLast((copy) => stagedPathOf(copy, local) !== undefined);
    const now = staged === undefined ? local : stagedPathOf(staged, local)!;
    yield* confinedPath(now, [places.shared.here], want, places.secrets);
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
export const threadPlacesHere: Effect.Effect<(thread: Thread) => Effect.Effect<ThreadPlaces>> =
  Effect.gen(function* () {
    const hosts = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
    const sharedFolders = Option.getOrUndefined(yield* Effect.serviceOption(SharedFolders));
    const nameOf = yield* machineNames;
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    const secrets = config?.secretPaths ?? [];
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
 * `ask_user`'s and `ask_question`'s visuals and references placed for the thread that asks
 * (`confineQuestionVisuals` over `placedPath`), their copies staged in `made`: what has none passes
 * as it is. The caller places them once the question is accepted (`withCopiesTakenBack`).
 */
export const questionVisualsFor =
  (
    store: Pick<ThreadStoreShape, "getThread">,
    placesOf: (thread: Thread) => Effect.Effect<ThreadPlaces>,
  ) =>
  <
    I extends {
      readonly options?: ReadonlyArray<QuestionChoice> | undefined;
      readonly mock?: string | undefined;
      readonly refs?: ReadonlyArray<string> | undefined;
    },
  >(
    tool: string,
    caller: ThreadId,
    input: I,
    made: Array<MadeCopy>,
  ): Effect.Effect<I, AppToolError> =>
    Effect.gen(function* () {
      if (
        input.mock === undefined &&
        input.refs === undefined &&
        !(input.options ?? []).some(hasVisuals)
      )
        return input;
      const thread = yield* store
        .getThread(caller)
        .pipe(Effect.mapError(() => new AppToolError({ tool, message: "unknown thread" })));
      const places = yield* placesOf(thread);
      return yield* confineQuestionVisuals(input, (path, want) =>
        placedPath(places, path, want, made),
      ).pipe(Effect.mapError((refused) => new AppToolError({ tool, message: refused.message })));
    });

/**
 * Runs `run`, whose copies stay staged (`MadeCopy`), and places them only when it succeeds and
 * `kept` says its result was accepted, such as a question recorded; otherwise drops them, so a
 * refused question leaves the shared folder, and every card made before, as they were.
 */
export const withCopiesTakenBack = <A, E>(
  run: (made: Array<MadeCopy>) => Effect.Effect<A, E>,
  kept: (result: A) => boolean = () => true,
): Effect.Effect<A, E | MockRefused> =>
  Effect.suspend(() => {
    const made: Array<MadeCopy> = [];
    return run(made).pipe(
      Effect.onError(() => takeBackCopies(made)),
      Effect.tap((result) => (kept(result) ? keepCopies(made) : takeBackCopies(made))),
    );
  });

/**
 * `withCopiesTakenBack` for `ask_user` and `ask_question`: the copies are placed only once the
 * question is recorded (`kept`), and a copy that can't be placed is the tool's refusal.
 */
export const placedForQuestion = <A, E>(
  tool: string,
  run: (made: Array<MadeCopy>) => Effect.Effect<A, E>,
  kept?: (result: A) => boolean,
) =>
  withCopiesTakenBack(run, kept).pipe(
    Effect.catchIf(
      (error): error is MockRefused => error instanceof MockRefused,
      (refused) => Effect.fail(new AppToolError({ tool, message: refused.message })),
    ),
  );
