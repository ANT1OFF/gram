// The way out of a folder the remote had nothing of, on a machine that is replaced again and again:
// a person has it made again from the machine's clone, so a resume must leave one there.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import { Worktrees } from "@gram/git";
import * as Effect from "effect/Effect";
import { hasGit, removeDir, run, tempDir } from "../git/test-repo.ts";
import { restoreOnMachine } from "./machine-restore.ts";
import { cloneIdentityOf } from "./repos.ts";
import { folderMadeAgain } from "./restored-folder.ts";
import { makeStopMarks } from "./stop-marks.ts";
import { MACHINE, thread, URL } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";
import { live, replaced, worktree } from "./stop-test-fixtures.ts";

const present = (path: string) => Effect.sync(() => existsSync(path));

describe.skipIf(!hasGit)("a thread the remote has nothing of, on a disk after the next", () => {
  it.live.each([
    ["from its branch, pushed since", false],
    ["again from the default branch", true],
  ] as const)("has its folder made %s", ([, afresh]) =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/main");
      const machine = tempDir();
      yield* Effect.addFinalizer(() => Effect.sync(() => removeDir(machine)));
      const clone = join(machine, "clones", "widgets");
      const cwd = join(machine, "trees", "lost");
      const id = ThreadId.make("t-lost");
      const lost = thread(id, {
        path: cwd,
        branch: "gram/lost",
        repoRoot: clone,
        cloneIdentity: cloneIdentityOf(URL)!,
      });
      const stops = makeStopMarks();
      for (const disk of ["disk-aaaaaaaa", "disk-bbbbbbbb", "disk-cccccccc"]) {
        removeDir(join(machine, "clones"));
        stops.arrive(MACHINE, { diskId: disk });
        const { stop } = yield* replaced(origin, clone);
        const deps = {
          hosts: { connection: () => Effect.succeed({ git: { present }, stop }), stops },
          store: { listThreads: Effect.succeed([lost]) },
          runtimes: { startSession: () => Effect.void },
        } as unknown as StopResumeDeps;
        yield* resumeHost(deps, MACHINE);
        expect(stops.blocked(MACHINE, id)).toContain("Nothing was kept");
      }
      if (!afresh) run(repo, "push", "--quiet", "origin", "HEAD:refs/heads/gram/lost");
      const worktrees = yield* Worktrees;
      const restored = yield* restoreOnMachine(
        {
          madeAgain: (of, path, anew) =>
            folderMadeAgain(stops, MACHINE, of, { cwd: path, afresh: anew }, present),
        },
        { worktrees },
        { thread: lost, fromPr: undefined, afresh, openCheckouts: [] },
      );
      expect(restored).toMatchObject({ kind: "restored", source: "origin" });
      expect(readFileSync(join(cwd, ".git"), "utf8")).toContain("gitdir:");
      expect(stops.blocked(MACHINE, id)).toBeUndefined();
    }).pipe(Effect.scoped, live),
  );
});
