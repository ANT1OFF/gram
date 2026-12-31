import { errnoCode, InvalidState, type ThreadId } from "@gram/contracts";
import {
  PROFILE_FILES_MAX,
  PROFILE_FILES_MAX_BYTES,
  type ProfileFile,
  profilePathProblem,
} from "@gram/contracts/server";
import { git, Proc, type ProcShape, realPath, relativeInside } from "@gram/git";
import * as Effect from "effect/Effect";
import { lstat, mkdir, rm, rmdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { excludeLaid, layProfileFiles } from "../thread-profiles/lay.ts";

/** The folder under the host's clones where threads that work in no repository get theirs. */
export const HOST_THREADS_DIR = ".threads";

export interface HostThreadPlaces {
  /**
   * `threadId`'s own folder, made new with `files` in it; where it is. With `keep` a folder already
   * there is taken as it is, and only the files it lacks are laid.
   */
  readonly make: (
    threadId: ThreadId,
    files: ReadonlyArray<ProfileFile>,
    options?: { readonly keep?: boolean },
  ) => Effect.Effect<{ readonly path: string }, InvalidState>;
  /** `files` laid in `checkout`, a worktree of the host's clones; which were written. */
  readonly lay: (
    checkout: string,
    files: ReadonlyArray<ProfileFile>,
  ) => Effect.Effect<{ readonly laid: ReadonlyArray<string> }, InvalidState>;
  /** `threadId`'s own folder deleted, when there is one. */
  readonly remove: (threadId: ThreadId) => Effect.Effect<void>;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const refuse = (message: string) => new InvalidState({ message });

const checked = (files: ReadonlyArray<ProfileFile>): Effect.Effect<void, InvalidState> => {
  if (files.length > PROFILE_FILES_MAX)
    return Effect.fail(refuse(`A thread is given at most ${PROFILE_FILES_MAX} files.`));
  let bytes = 0;
  const seen = new Set<string>();
  for (const file of files) {
    const problem = profilePathProblem(file.path);
    if (problem !== undefined) return Effect.fail(refuse(problem));
    const key = file.path.normalize("NFC").toLowerCase();
    if (seen.has(key)) return Effect.fail(refuse("Two of the files share a path."));
    seen.add(key);
    bytes += Buffer.byteLength(file.content, "utf8");
  }
  return bytes > PROFILE_FILES_MAX_BYTES
    ? Effect.fail(
        refuse(`A thread's files hold at most ${PROFILE_FILES_MAX_BYTES} bytes together.`),
      )
    : Effect.void;
};

/**
 * The places under `clones`, the folder the host keeps its clones in (`hostRepos`). A thread's own
 * folder is `<clones>/.threads/<thread id>`: inside the one folder of the host's a session may
 * open in (`folderGate`), and under a name no clone is filed at.
 */
export const threadPlacesOnHost = (proc: ProcShape, clones: string): HostThreadPlaces => {
  const root = join(resolve(clones), HOST_THREADS_DIR);
  const folderOf = (threadId: ThreadId): Effect.Effect<string, InvalidState> =>
    SAFE_ID.test(threadId)
      ? Effect.succeed(join(root, threadId))
      : Effect.fail(refuse(`Not a thread id: ${threadId}`));

  return {
    make: (threadId, files, options) =>
      Effect.gen(function* () {
        const keep = options?.keep === true;
        yield* checked(files);
        const folder = yield* folderOf(threadId);
        const made = yield* Effect.tryPromise({
          try: async () => {
            await mkdir(root, { recursive: true, mode: 0o700 });
            if (!(await lstat(root)).isDirectory()) return "linked" as const;
            await mkdir(folder, { mode: 0o700 }).catch(async (error: unknown) => {
              const kept = keep && errnoCode(error) === "EEXIST";
              if (!kept || !(await lstat(folder)).isDirectory()) throw error;
            });
            const [real, base] = await Promise.all([realPath(folder), realPath(resolve(clones))]);
            if (real === join(base, HOST_THREADS_DIR, threadId)) return "made" as const;
            if (!keep) await rmdir(folder).catch(() => undefined);
            return "linked" as const;
          },
          catch: (cause) =>
            refuse(
              errnoCode(cause) === "EEXIST"
                ? "This machine already has a folder for that thread."
                : "This machine couldn't make the thread's folder.",
            ),
        });
        if (made === "linked")
          return yield* refuse("This machine's folder for threads isn't a folder of its own.");
        yield* layProfileFiles(folder, files, { keepExisting: keep }).pipe(
          Effect.tapError(() =>
            keep
              ? Effect.void
              : Effect.promise(() =>
                  rm(folder, { recursive: true, force: true }).catch(() => undefined),
                ),
          ),
        );
        return { path: yield* Effect.promise(() => realPath(folder).catch(() => folder)) };
      }),
    lay: (checkout, files) =>
      Effect.gen(function* () {
        yield* checked(files);
        const inside = yield* Effect.tryPromise({
          try: async () => {
            const [real, base] = await Promise.all([realPath(checkout), realPath(resolve(clones))]);
            const below = relativeInside(base, real);
            if (below === undefined || below === "") return undefined;
            const names = below.split(sep);
            if (names[0] === HOST_THREADS_DIR) return undefined;
            if (names.some((name) => name.toLowerCase() === ".git")) return undefined;
            return (await lstat(join(real, ".git"))).isFile() ? real : undefined;
          },
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));
        const top =
          inside === undefined
            ? undefined
            : yield* git(inside, ["rev-parse", "--show-toplevel"]).pipe(
                Effect.provideService(Proc, proc),
                Effect.map((out) => (out.status === 0 ? out.stdout.trim() : undefined)),
                Effect.orElseSucceed(() => undefined),
              );
        const same =
          inside !== undefined && top !== undefined
            ? yield* Effect.promise(() =>
                realPath(top).then(
                  (real) => real === inside,
                  () => false,
                ),
              )
            : false;
        if (inside === undefined || !same)
          return yield* refuse("Files are laid only in a worktree of this machine's clones.");
        const laid = yield* layProfileFiles(inside, files, { keepExisting: true });
        yield* excludeLaid(proc, inside, laid);
        return { laid };
      }),
    remove: (threadId) =>
      folderOf(threadId).pipe(
        Effect.flatMap((folder) =>
          Effect.promise(() => rm(folder, { recursive: true, force: true }).catch(() => undefined)),
        ),
        Effect.ignore,
      ),
  };
};
