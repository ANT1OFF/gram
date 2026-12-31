import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ThreadId } from "@gram/contracts";
import type { HostBusy } from "@gram/contracts/host";
import { Proc, ProcLive, realPath, WorktreesLive } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { removeDir, run, tempDir, write } from "../git/test-repo.ts";
import { worldRepo } from "../git/test-template.ts";
import { makeAdmission } from "./admission.ts";
import { stopOn } from "./stop.ts";

export const IDLE: HostBusy = { turns: 0, terminals: 0, clones: 0, checks: 0 };
export const THREAD = ThreadId.make("thread-1");
/** The tests' remote is a bare repository on disk. */
export const FILE = "file";
export const live = Effect.provide(WorktreesLive.pipe(Layer.provideMerge(ProcLive)));

/** Clones `origin`'s main at `into`, with an identity to commit there: a clone has none of its own. */
export const cloneTo = (origin: string, into: string) => {
  run(
    join(origin, ".."),
    "clone",
    "--quiet",
    "--branch",
    "main",
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    origin,
    into,
  );
  return into;
};

/** A repository with uncommitted work and a bare `origin` beside it, removed with the scope. */
export const worktree = Effect.gen(function* () {
  const dir = tempDir();
  yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(dir)));
  const repo = worldRepo(dir);
  const origin = join(dir, "origin.git");
  run(dir, "init", "--bare", "--quiet", origin);
  run(repo, "remote", "add", "origin", origin);
  write(join(repo, "tracked.txt"), "work in progress\n");
  write(join(repo, "new.txt"), "untracked\n");
  return { repo, origin };
});

/**
 * A stop on another disk, whose clones of the tests' remote are made under `disk`, or at `at`: the
 * path the machine's clone had on the disk that was lost.
 */
export const replaced = (origin: string, at?: string) =>
  Effect.gen(function* () {
    const disk = tempDir();
    yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(disk)));
    const clone = at ?? join(disk, "clones", "widgets");
    const asked: Array<string> = [];
    const stop = stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      protocols: FILE,
      ensure: (url) =>
        Effect.promise(async () => {
          asked.push(url);
          if (!existsSync(clone)) {
            mkdirSync(join(clone, ".."), { recursive: true });
            run(disk, "clone", "--quiet", "--branch", "main", origin, clone);
          }
          return { path: await realPath(clone) };
        }),
    });
    return { disk, clone, asked, stop };
  });
