import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { cloneIdentityOf } from "./repos.ts";
import { folderMadeAgain, openInNewFolders } from "./restored-folder.ts";
import { makeStopMarks } from "./stop-marks.ts";
import { COMMIT, MACHINE, machine, thread, THREADS, URL } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";
import { KEPT_WORK_GONE_REASON } from "./stop.ts";
import { restoreGateOf } from "./worker-host.ts";

const NOTHING = "/clones/widgets-trees/nothing";
const REFUSED = "/clones/widgets-trees/refused";
const of = (id: string) => THREADS.find((each) => each.id === id)!;

const resumed = (present: ReadonlyArray<string>, threads: ReadonlyArray<Thread> = THREADS) =>
  Effect.gen(function* () {
    const { deps: made } = machine(present, true);
    const deps = {
      ...made,
      store: { listThreads: Effect.succeed(threads) },
    } as unknown as StopResumeDeps;
    const { stops } = deps.hosts;
    stops.away(MACHINE);
    stops.back(MACHINE);
    yield* resumeHost(deps, MACHINE);
    return {
      deps,
      stops,
      blocked: (id: string) => stops.blocked(MACHINE, id as ThreadId),
      madeAgain: (which: Thread, cwd: string, afresh = false) =>
        folderMadeAgain(stops, MACHINE, which, { cwd, afresh }, (path) =>
          Effect.succeed(present.includes(path)),
        ),
    };
  });

describe("a folder a person had made again", () => {
  it.effect("opens its thread, and a later resume there doesn't hold it off again", () =>
    Effect.gen(function* () {
      const present: Array<string> = [];
      const { deps, blocked, madeAgain } = yield* resumed(present);
      expect(blocked("t-nothing")).toContain("Nothing was kept");
      present.push(NOTHING);
      yield* madeAgain(of("t-nothing"), NOTHING);
      expect(blocked("t-nothing")).toBeUndefined();
      yield* resumeHost(deps, MACHINE);
      expect(blocked("t-nothing")).toBeUndefined();
    }),
  );

  it.effect(
    "stays held off when its saved work couldn't be fetched, as a save would go over it",
    () =>
      Effect.gen(function* () {
        const { stops, blocked, madeAgain } = yield* resumed([]);
        const why = blocked("t-refused");
        expect(why).toContain("git fetch failed");
        yield* madeAgain(of("t-refused"), REFUSED);
        expect(blocked("t-refused")).toBe(why);
        expect(stops.isFolderOwed(MACHINE, REFUSED)).toBe(true);
      }),
  );

  it.effect("opens without work that is gone from the remote only when the person chose that", () =>
    Effect.gen(function* () {
      const { stops, blocked, madeAgain } = yield* resumed([]);
      const id = of("t-nothing").id;
      stops.keep(MACHINE, id, NOTHING, { commit: COMMIT, caughtUp: false, at: 1 });
      stops.block(MACHINE, id, KEPT_WORK_GONE_REASON);
      yield* madeAgain(of("t-nothing"), NOTHING);
      expect(blocked("t-nothing")).toBe(KEPT_WORK_GONE_REASON);
      yield* madeAgain(of("t-nothing"), NOTHING, true);
      expect(blocked("t-nothing")).toBeUndefined();
      yield* madeAgain(of("t-refused"), REFUSED, true);
      expect(blocked("t-refused")).toContain("git fetch failed");
    }),
  );

  it.effect("stays held off when the hold's reason may be another folder's than the kept one", () =>
    Effect.gen(function* () {
      const other = "/clones/widgets-trees/other";
      const both = {
        ...of("t-nothing"),
        extraCheckouts: [
          thread("t-other", { path: other, cloneIdentity: cloneIdentityOf(URL)! }).checkout,
        ],
      } as unknown as Thread;
      const present: Array<string> = [];
      const { stops, blocked, madeAgain } = yield* resumed(present, [both]);
      const why = blocked("t-nothing");
      expect(why).toContain("Nothing was kept");
      stops.keep(MACHINE, both.id, other, { commit: COMMIT, caughtUp: false, at: 1 });
      present.push(NOTHING, other);
      yield* madeAgain(both, NOTHING);
      yield* madeAgain(both, other, true);
      expect(blocked("t-nothing")).toBe(why);
      expect(stops.isFolderOwed(MACHINE, other)).toBe(true);
    }),
  );

  it.effect("stays held off when a stop did keep work of that folder", () =>
    Effect.gen(function* () {
      const { stops, blocked, madeAgain } = yield* resumed([]);
      stops.keep(MACHINE, of("t-nothing").id, NOTHING, { commit: COMMIT, caughtUp: false, at: 1 });
      const why = blocked("t-nothing");
      yield* madeAgain(of("t-nothing"), NOTHING);
      expect(blocked("t-nothing")).toBe(why);
    }),
  );

  it.effect("stays held off while another of its folders isn't back", () =>
    Effect.gen(function* () {
      const other = "/clones/widgets-trees/other";
      const both = {
        ...of("t-nothing"),
        extraCheckouts: [
          thread("t-other", { path: other, cloneIdentity: cloneIdentityOf(URL)! }).checkout,
        ],
      } as unknown as Thread;
      const present: Array<string> = [];
      const { stops, blocked, madeAgain } = yield* resumed(present, [both]);
      expect(blocked("t-nothing")).toContain("Nothing was kept");
      present.push(NOTHING);
      yield* madeAgain(both, NOTHING);
      expect(blocked("t-nothing")).toBeDefined();
      expect(stops.isFolderOwed(MACHINE, NOTHING)).toBe(false);
      present.push(other);
      yield* madeAgain(both, other);
      expect(blocked("t-nothing")).toBeUndefined();
    }),
  );
});

const owing = () => {
  const stops = makeStopMarks();
  stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa", bootId: "boot-aaaaaaaa" });
  stops.arrive(MACHINE, { diskId: "disk-bbbbbbbb", bootId: "boot-bbbbbbbb" });
  return stops;
};

// 30 December 2026: a person's machine came back on a new disk, and two new threads waited minutes
// behind the folders of threads finished weeks before, which had nothing to do with them.
describe("a thread created while its machine puts other threads' folders back", () => {
  const NEW = "/clones/widgets-trees/new";
  const created = thread("t-new", { path: NEW });

  it.effect("opens at once in the folder made for it, and the others still wait", () =>
    Effect.gen(function* () {
      const stops = owing();
      stops.folderDone(MACHINE, NEW, stops.generation(MACHINE));
      yield* openInNewFolders(stops, created);
      expect(restoreGateOf(stops, MACHINE, created.id)).toBeUndefined();
      expect(restoreGateOf(stops, MACHINE, of("t-nothing").id)).toBe("wait");
    }),
  );

  it.effect("opens at once where the machine came back on the disk it had", () =>
    Effect.gen(function* () {
      const stops = makeStopMarks();
      stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa", bootId: "boot-aaaaaaaa" });
      stops.stopped(MACHINE, []);
      stops.away(MACHINE);
      stops.arrive(MACHINE, { diskId: "disk-aaaaaaaa", bootId: "boot-bbbbbbbb" });
      expect(restoreGateOf(stops, MACHINE, created.id)).toBe("wait");
      stops.folderDone(MACHINE, NEW, stops.generation(MACHINE));
      yield* openInNewFolders(stops, created);
      expect(restoreGateOf(stops, MACHINE, created.id)).toBeUndefined();
    }),
  );

  it.effect("waits where its folder wasn't made for it, or was made on the disk before", () =>
    Effect.gen(function* () {
      const stops = owing();
      yield* openInNewFolders(stops, created);
      expect(restoreGateOf(stops, MACHINE, created.id)).toBe("wait");
      const before = stops.generation(MACHINE);
      stops.arrive(MACHINE, { diskId: "disk-cccccccc", bootId: "boot-cccccccc" });
      stops.folderDone(MACHINE, NEW, before);
      yield* openInNewFolders(stops, created);
      expect(restoreGateOf(stops, MACHINE, created.id)).toBe("wait");
    }),
  );
});
