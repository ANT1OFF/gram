import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import { Proc, WIP_LEASE_REFUSED, wipRef } from "@gram/git";
import * as Effect from "effect/Effect";
import { run, write } from "../git/test-repo.ts";
import { makeAdmission } from "./admission.ts";
import { type MachineMarksByHost, makeStopMarks } from "./stop-marks.ts";
import { MACHINE, THREADS } from "./stop-resume-test-fixtures.ts";
import { keepThreadWork, prepareStop, type StopResumeDeps } from "./stop-resume.ts";
import { FILE, IDLE, live, worktree } from "./stop-test-fixtures.ts";
import { type HostStop, stopOn } from "./stop.ts";
import { startUnsavedNotices, unsavedCause } from "./unsaved-notices.ts";

const GITHUB =
  "remote: refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission";

interface Asked {
  readonly checkouts: ReadonlyArray<{ readonly threadId: ThreadId; readonly cwd: string }>;
}
const answered = (request: Asked, note: string) =>
  request.checkouts.map((checkout) => ({ ...checkout, pushed: false, note }));

/** A machine every folder of which is refused with `note`, and what the person is told. */
const refusing = (
  note: () => string,
  initial: MachineMarksByHost = {},
  real?: { readonly stop: HostStop; readonly thread: Thread },
) =>
  Effect.gen(function* () {
    let written = initial;
    const stops = makeStopMarks(undefined, undefined, undefined, undefined, {
      initial,
      save: (all) => void (written = all),
    });
    const deps = {
      hosts: {
        connection: () =>
          Effect.succeed({
            hello: { capabilities: [], features: [] },
            stop: real?.stop ?? {
              cancel: Effect.void,
              keep: (request: Asked) => Effect.succeed(answered(request, note())),
              prepare: (request: Asked) =>
                Effect.succeed({
                  idle: true,
                  busy: { turns: 0, terminals: 0, clones: 0, checks: 0 },
                  kept: answered(request, note()),
                }),
            },
          }),
        stops,
      },
      store: { listThreads: Effect.succeed([THREADS[0]!, THREADS[1]!]) },
      runtimes: { restSession: () => Effect.succeed("rested") },
    } as unknown as StopResumeDeps;
    const told: Array<{ body?: string; threadId?: string }> = [];
    yield* startUnsavedNotices({
      stops,
      store: {
        getThread: (id: ThreadId) =>
          Effect.succeed({ ...THREADS.find((each) => each.id === id), title: "Work" } as Thread),
      },
      hub: { publish: (event: never) => Effect.sync(() => void told.push(event)) },
    });
    const settle = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow);
    return { deps, told, written: () => written, settle };
  });

describe("telling the person of a folder that can't be saved", () => {
  it.effect("is done as a stop is readied, for each folder, with what to do, and not again", () =>
    Effect.gen(function* () {
      let note = WIP_LEASE_REFUSED;
      const { deps, told, settle, written } = yield* refusing(() => note);
      yield* prepareStop(deps, MACHINE);
      yield* settle;
      expect(told.map((each) => each.threadId)).toEqual(["t-worker", "t-here"]);
      expect(told[0]!.body).toMatch(/^\/clones\/widgets-trees\/worker: .*push its branch/);
      expect(told[1]!.body).toContain("/clones/widgets-trees/here");
      // The next readying, and a keep after a turn, find the same.
      yield* prepareStop(deps, MACHINE);
      yield* keepThreadWork(deps, MACHINE, THREADS[0]!);
      yield* settle;
      expect(told).toHaveLength(2);
      // Another cause is news, once.
      note = GITHUB;
      yield* keepThreadWork(deps, MACHINE, THREADS[0]!);
      yield* keepThreadWork(deps, MACHINE, THREADS[0]!);
      yield* settle;
      expect(told).toHaveLength(3);
      expect(told[2]!.body).toContain(".github/workflows");
      // Nor does a restart of this Gram say it again.
      const next = yield* refusing(() => note, written());
      yield* keepThreadWork(next.deps, MACHINE, THREADS[0]!);
      yield* next.settle;
      expect(next.told).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.live(
    "is done again once the folder was saved in between, and not while the cause stands",
    () =>
      Effect.gen(function* () {
        const { repo, origin } = yield* worktree;
        run(repo, "push", "--quiet", "origin", "main");
        const stop = stopOn({
          proc: yield* Proc,
          busy: Effect.succeed(IDLE),
          admission: makeAdmission(),
          protocols: FILE,
        });
        const thread = { ...THREADS[0]!, checkout: { ...THREADS[0]!.checkout, path: repo } };
        const { deps, told, settle } = yield* refusing(() => "", {}, { stop, thread });
        const ref = wipRef(thread.id, repo);
        const othersSave = (name: string) => {
          const tree = run(origin, "rev-parse", "main^{tree}").trim();
          const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
          run(
            origin,
            "update-ref",
            ref,
            run(origin, ...who, "commit-tree", tree, "-m", name).trim(),
          );
        };
        const keep = Effect.gen(function* () {
          const kept = yield* keepThreadWork(deps, MACHINE, thread);
          yield* settle;
          return kept[0]!;
        });
        othersSave("one");
        expect(yield* keep).toMatchObject({ pushed: false });
        expect(yield* keep).toMatchObject({ pushed: false });
        expect(told).toHaveLength(1);
        // Committed and pushed as they were told: safe, but the next edit fails for the same save.
        run(repo, "add", "-A");
        run(repo, "commit", "--quiet", "-m", "as told");
        run(repo, "push", "--quiet", "origin", "main");
        expect(yield* keep).toMatchObject({ pushed: true, caughtUp: true });
        write(join(repo, "more.txt"), "more\n");
        expect(yield* keep).toMatchObject({ pushed: false });
        expect(told).toHaveLength(1);
        expect(told[0]!.body).toContain("later work");
        // That save gone, the folder's work is saved; then another takes its place.
        run(origin, "update-ref", "-d", ref);
        expect(yield* keep).toMatchObject({ pushed: true });
        othersSave("two");
        write(join(repo, "more.txt"), "more still\n");
        expect(yield* keep).toMatchObject({ pushed: false });
        expect(told).toHaveLength(2);
      }).pipe(Effect.scoped, live),
  );

  it("is only for what stays so until they act", () => {
    expect(unsavedCause(undefined)).toBeUndefined();
    expect(unsavedCause("git push failed: timed out")).toBeUndefined();
    expect(unsavedCause("The requested URL returned error: 403")).toBeUndefined();
    expect(unsavedCause(GITHUB)).toBe("workflow-files");
  });
});
