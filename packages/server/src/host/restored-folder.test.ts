import { describe, expect, it } from "@effect/vitest";
import type { Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { cloneIdentityOf } from "./repos.ts";
import { folderMadeAgain } from "./restored-folder.ts";
import { COMMIT, MACHINE, machine, thread, THREADS, URL } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";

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
      madeAgain: (which: Thread, cwd: string) =>
        folderMadeAgain(stops, MACHINE, which, cwd, (path) =>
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
