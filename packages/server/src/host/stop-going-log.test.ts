// What the log says of a machine about to go that was readied to stop just before: whoever stops it
// has closed its way to the remote by then, so the second keep's push is refused. Real git against a
// bare remote on disk, whose folder is moved away for the refusal.

import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import { Proc, wipRef } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import { hasGit, removeDir, run, write } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { makeStopMarks } from "./stop-marks.ts";
import { MACHINE } from "./stop-resume-test-fixtures.ts";
import { prepareStop, readyOnGoing, type StopResumeDeps } from "./stop-resume.ts";
import { FILE, IDLE, live, replaced, THREAD, worktree } from "./stop-test-fixtures.ts";
import { stopOn } from "./stop.ts";

const SAID = "a machine about to go was readied to stop";

/** A machine with one thread's folder, `repo`, and what is logged as it goes. */
const going = (repo: string) =>
  Effect.gen(function* () {
    const stop = stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      protocols: FILE,
    });
    const stops = makeStopMarks();
    const thread = {
      id: THREAD,
      checkout: { kind: "worktree", hostId: MACHINE, path: repo },
    } as unknown as Thread;
    const deps = {
      hosts: {
        connection: () => Effect.succeed({ hello: { capabilities: [], features: [] }, stop }),
        stops,
      },
      store: { listThreads: Effect.succeed([thread]) },
      runtimes: { restSession: () => Effect.succeed("rested") },
      settings: { getSettings: Effect.succeed({ hosting: { enabled: true } }) },
    } as unknown as Parameters<typeof readyOnGoing>[0] & StopResumeDeps;
    const lines: Array<{ level: string; [key: string]: unknown }> = [];
    const logger = Logger.make(({ message, fiber, logLevel }) => {
      if ([message].flat().includes(SAID))
        lines.push({ level: logLevel, ...fiber.getRef(References.CurrentLogAnnotations) });
    });
    const go = readyOnGoing(deps)(MACHINE, 35_000).pipe(Effect.provide(Logger.layer([logger])));
    return { deps, stops, lines, go };
  });

describe.skipIf(!hasGit)("a machine about to go, readied before, whose push is refused", () => {
  it.live("says its work was saved before, and holds a resume to that save", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "main");
      const { deps, stops, lines, go } = yield* going(repo);
      expect((yield* prepareStop(deps, MACHINE)).kept).toMatchObject([{ pushed: true }]);
      const saved = stops.keptOf(MACHINE, THREAD, repo)!;
      renameSync(origin, `${origin}.closed`);
      yield* go;
      expect(lines).toMatchObject([
        { level: "Info", kept: 0, savedBefore: 1, missed: 0, notes: [expect.any(String)] },
      ]);
      expect(stops.keptOf(MACHINE, THREAD, repo)).toEqual(saved);
      renameSync(`${origin}.closed`, origin);
      // The disk is lost with the machine: all of it comes back from the first save.
      removeDir(repo);
      const { stop: next } = yield* replaced(origin);
      expect(
        yield* next.restore!({ threadId: THREAD, cwd: repo, url: origin, commit: saved.commit }),
      ).toMatchObject({ restored: true, uncommitted: true });
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("work in progress\n");
      expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("untracked\n");
    }).pipe(Effect.scoped, live),
  );

  it.live("says so of a folder whose branch already held everything", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "add", "--all");
      run(repo, "commit", "--quiet", "-m", "all of it");
      run(repo, "push", "--quiet", "origin", "main");
      const { deps, lines, go } = yield* going(repo);
      expect((yield* prepareStop(deps, MACHINE)).kept).toMatchObject([{ caughtUp: true }]);
      renameSync(origin, `${origin}.closed`);
      yield* go;
      expect(lines).toMatchObject([{ level: "Info", kept: 0, savedBefore: 1, missed: 0 }]);
    }).pipe(Effect.scoped, live),
  );

  it.live("still warns of work written after that save, or never saved", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      const { deps, lines, go } = yield* going(repo);
      yield* prepareStop(deps, MACHINE);
      write(join(repo, "tracked.txt"), "written since\n");
      renameSync(origin, `${origin}.closed`);
      yield* go;
      expect(lines).toMatchObject([{ level: "Warn", kept: 0, savedBefore: 0, missed: 1 }]);
      const never = yield* going(repo);
      yield* never.go;
      expect(never.lines).toMatchObject([{ level: "Warn", kept: 0, savedBefore: 0, missed: 1 }]);
    }).pipe(Effect.scoped, live),
  );

  it.live("still warns when the remote holds other work in its place", () =>
    Effect.gen(function* () {
      const { repo, origin } = yield* worktree;
      run(repo, "push", "--quiet", "origin", "main");
      const { deps, lines, go } = yield* going(repo);
      yield* prepareStop(deps, MACHINE);
      const tree = run(origin, "rev-parse", "main^{tree}").trim();
      const other = run(
        origin,
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.test",
        "commit-tree",
        tree,
        "-m",
        "another machine's",
      ).trim();
      run(origin, "update-ref", wipRef(THREAD, repo), other);
      yield* go;
      expect(lines).toMatchObject([{ level: "Warn", kept: 0, savedBefore: 0, missed: 1 }]);
    }).pipe(Effect.scoped, live),
  );
});
