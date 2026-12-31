import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { MAX_DIFF_READ_BYTES, parseGitDiffCapped, type DiffFile } from "./diff.ts";
import { FILE_DIFF_GIT_ARGS } from "./diff-file.ts";
import { CheckpointError } from "./errors.ts";
import { git, gitFailMsg } from "./exec.ts";
import { Proc, type ProcOutput } from "./proc.ts";
import { fail, headOid, pinCommit, readRef, repoTopOrFail, run } from "./checkpoint-git.ts";
import { linksApart, restoreFiles } from "./restore-files.ts";
import { undoTurnFiles, type TurnUndo } from "./turn-undo.ts";
import { checkpointTree, dropKeptIndexes, writeWorktreeTree } from "./worktree-tree.ts";

export { restoreFiles, writeWorktreeTree };

export const CHECKPOINT_REF_PREFIX = "refs/gram/checkpoints";

export const IDENTITY_ENV = {
  GIT_AUTHOR_NAME: "Gram",
  GIT_AUTHOR_EMAIL: "gram@localhost",
  GIT_COMMITTER_NAME: "Gram",
  GIT_COMMITTER_EMAIL: "gram@localhost",
};

/** A thread or turn id usable as one refname component. */
export const isValidCheckpointId = (id: string): boolean =>
  /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(id) && !id.includes("..") && !id.endsWith(".lock");

export const checkpointRef = (threadId: string, turnId: string): string =>
  `${CHECKPOINT_REF_PREFIX}/${threadId}/${turnId}`;

const refsUnder = (top: string, prefix: string) =>
  run(top, ["for-each-ref", "--format=%(objectname) %(refname) %(symref)", `${prefix}/`]).pipe(
    Effect.map((out) =>
      out.stdout
        .split("\n")
        .map((line) => line.split(" "))
        .filter((parts) => parts.length === 3 && parts[1] !== "")
        .map(([oid, ref, symref]) => [oid!, ref!, symref !== ""] as const),
    ),
  );

/** The checkpoints a thread keeps in a repository: the start and end of its newest 200 turns. */
export const KEPT_CHECKPOINTS = 400;

const dropRefs = (top: string, refs: ReadonlyArray<string>) =>
  refs.length === 0
    ? Effect.void
    : run(
        top,
        ["update-ref", "--no-deref", "--stdin"],
        {},
        refs.map((ref) => `delete ${ref}\n`).join(""),
      ).pipe(Effect.asVoid);

const dropOldest = (top: string, threadId: string) =>
  run(top, [
    "for-each-ref",
    "--sort=-creatordate",
    "--format=%(refname)",
    `${CHECKPOINT_REF_PREFIX}/${threadId}/`,
  ]).pipe(
    Effect.flatMap((out) =>
      dropRefs(
        top,
        out.stdout
          .split("\n")
          .filter((ref) => ref !== "")
          .slice(KEPT_CHECKPOINTS),
      ),
    ),
  );

const LEFT_OUT = "Left out, with no commit yet: ";

/** Snapshot the working tree into `refs/gram/checkpoints/<thread>/<turn>`; returns the ref. */
export const snapshotCheckpoint = (repo: string, threadId: string, turnId: string) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId) || !isValidCheckpointId(turnId)) {
      return yield* fail("invalid thread or turn id");
    }
    const top = yield* repoTopOrFail(repo);
    const parent = yield* headOid(top);
    const { tree, leftOut } = yield* checkpointTree(top, threadId);
    const commit = (yield* run(
      top,
      [
        "commit-tree",
        tree,
        ...(parent === undefined ? [] : ["-p", parent]),
        "-m",
        `checkpoint ${threadId}/${turnId}`,
        ...(leftOut.length === 0 ? [] : ["-m", `${LEFT_OUT}${leftOut.join(", ")}`]),
      ],
      IDENTITY_ENV,
    )).stdout.trim();
    const ref = checkpointRef(threadId, turnId);
    yield* run(top, ["update-ref", "--no-deref", ref, commit]);
    yield* dropOldest(top, threadId);
    return ref;
  });

/**
 * What a checkpoint was taken of: `head`, the checkout's commit then (absent on an unborn branch),
 * and whether a repository of its own was in it whose files it doesn't hold.
 */
export const checkpointFacts = (repo: string, commit: string) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    const out = yield* run(top, ["show", "-s", "--format=%P%n%b", commit]);
    const [head = "", ...body] = out.stdout.split("\n");
    const leftOut = body.some((line) => line.startsWith(LEFT_OUT));
    if (head === "") return { incomplete: leftOut };
    return {
      head,
      incomplete: leftOut || (yield* linksApart(top, head, commit)).length > 0,
    };
  });

export interface CheckpointDiff {
  readonly files: ReadonlyArray<DiffFile>;
  readonly note?: string;
}

const targetOf = (top: string, to: string | "worktree") =>
  to === "worktree" ? Effect.map(checkpointTree(top), ({ tree }) => tree) : pinCommit(top, to);

/** Diff two checkpoint refs, or a ref against the live working tree (untracked files included). */
export const diffBetween = (repo: string, from: string, to: string | "worktree") =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    const base = yield* pinCommit(top, from);
    const target = yield* targetOf(top, to);
    const out = yield* git(
      top,
      [
        "-c",
        "core.quotepath=false",
        "-c",
        "diff.mnemonicPrefix=false",
        "diff",
        "--no-color",
        base,
        target,
      ],
      { maxOutputBytes: MAX_DIFF_READ_BYTES },
    ).pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "git diff failed"));
    const { files, note } = parseGitDiffCapped(out.stdout, out.truncated);
    return (note === undefined ? { files } : { files, note }) satisfies CheckpointDiff;
  });

/**
 * `git diff` of `paths` alone between a checkpoint and another or the live working tree (untracked
 * files included), as read up to `maxOutputBytes`; for paging through one file's patch.
 */
export const fileDiffBetween = (
  repo: string,
  from: string,
  to: string | "worktree",
  paths: ReadonlyArray<string>,
  options: { readonly ignoreWhitespace: boolean; readonly maxOutputBytes: number },
) =>
  Effect.gen(function* () {
    const top = yield* repoTopOrFail(repo);
    const base = yield* pinCommit(top, from);
    const target = yield* targetOf(top, to);
    const out = yield* git(
      top,
      [
        ...FILE_DIFF_GIT_ARGS,
        "diff",
        "--no-color",
        ...(options.ignoreWhitespace ? ["-w"] : []),
        base,
        target,
        "--",
        ...paths,
      ],
      { maxOutputBytes: options.maxOutputBytes },
    ).pipe(Effect.mapError((e) => new CheckpointError({ message: e.message })));
    if (out.status !== 0) return yield* fail(gitFailMsg(out, "git diff failed"));
    return out;
  });

const threadRefs = (top: string, threadId: string) =>
  refsUnder(top, `${CHECKPOINT_REF_PREFIX}/${threadId}`).pipe(
    Effect.map((refs) =>
      refs.map(
        ([, ref, symbolic]) =>
          [ref.slice(`${CHECKPOINT_REF_PREFIX}/${threadId}/`.length), ref, symbolic] as const,
      ),
    ),
  );

/** Turn ids checkpointed for a thread. A symbolic ref in the namespace is no checkpoint. */
export const listCheckpoints = (repo: string, threadId: string) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId)) return yield* fail("invalid thread id");
    const top = yield* repoTopOrFail(repo);
    return (yield* threadRefs(top, threadId))
      .filter(([, , symbolic]) => !symbolic)
      .map(([turn]) => turn)
      .toSorted();
  });

/**
 * The commit a thread's checkpoint of a turn holds, or undefined. A commit, not a name: callers
 * pin it, so the name changing meanwhile can't redirect them.
 */
export const resolveCheckpoint = (repo: string, threadId: string, turnId: string) =>
  Effect.gen(function* () {
    if (!isValidCheckpointId(threadId) || !isValidCheckpointId(turnId))
      return yield* fail("invalid thread or turn id");
    const top = yield* repoTopOrFail(repo);
    const read = yield* readRef(top, checkpointRef(threadId, turnId));
    return read.kind === "commit" ? read.oid : undefined;
  });

/**
 * Delete every checkpoint ref of a thread; returns how many turns. `--no-deref`: a symbolic ref
 * in the namespace is removed itself, never the branch it names.
 */
export const pruneCheckpoints = (repo: string, threadId: string) =>
  Effect.gen(function* () {
    const turns = yield* listCheckpoints(repo, threadId);
    const top = yield* repoTopOrFail(repo);
    const refs = yield* threadRefs(top, threadId);
    yield* dropRefs(
      top,
      refs.map(([, ref]) => ref),
    );
    yield* dropKeptIndexes(top, threadId);
    return turns.length;
  });

export class Checkpoints extends Context.Service<
  Checkpoints,
  {
    readonly snapshot: (
      repo: string,
      threadId: string,
      turnId: string,
    ) => Effect.Effect<string, CheckpointError>;
    readonly diffBetween: (
      repo: string,
      from: string,
      to: string | "worktree",
    ) => Effect.Effect<CheckpointDiff, CheckpointError>;
    readonly fileDiff: (
      repo: string,
      from: string,
      to: string | "worktree",
      paths: ReadonlyArray<string>,
      options: { readonly ignoreWhitespace: boolean; readonly maxOutputBytes: number },
    ) => Effect.Effect<ProcOutput, CheckpointError>;
    readonly restoreFiles: (repo: string, ref: string) => Effect.Effect<void, CheckpointError>;
    readonly undoTurn: (
      repo: string,
      start: string,
      end: string,
    ) => Effect.Effect<TurnUndo, CheckpointError>;
    readonly list: (
      repo: string,
      threadId: string,
    ) => Effect.Effect<ReadonlyArray<string>, CheckpointError>;
    readonly prune: (repo: string, threadId: string) => Effect.Effect<number, CheckpointError>;
    readonly resolve: (
      repo: string,
      threadId: string,
      turnId: string,
    ) => Effect.Effect<string | undefined, CheckpointError>;
  }
>()("@gram/git/Checkpoints") {}

export const CheckpointsLive = Layer.effect(
  Checkpoints,
  Effect.gen(function* () {
    const proc = yield* Proc;
    const provide = Effect.provideService(Proc, proc);
    return {
      snapshot: (repo, threadId, turnId) => provide(snapshotCheckpoint(repo, threadId, turnId)),
      diffBetween: (repo, from, to) => provide(diffBetween(repo, from, to)),
      fileDiff: (repo, from, to, paths, options) =>
        provide(fileDiffBetween(repo, from, to, paths, options)),
      restoreFiles: (repo, ref) => provide(restoreFiles(repo, ref)),
      undoTurn: (repo, start, end) => provide(undoTurnFiles(repo, start, end)),
      list: (repo, threadId) => provide(listCheckpoints(repo, threadId)),
      prune: (repo, threadId) => provide(pruneCheckpoints(repo, threadId)),
      resolve: (repo, threadId, turnId) => provide(resolveCheckpoint(repo, threadId, turnId)),
    };
  }),
);
