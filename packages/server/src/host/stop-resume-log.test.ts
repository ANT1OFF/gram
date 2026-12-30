// What a resume's log says of the threads it couldn't bring back: which they are, and whether a
// stop had kept work of them, by id alone.

import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import { COMMIT, MACHINE, machine } from "./stop-resume-test-fixtures.ts";
import { resumeHost, type StopResumeDeps } from "./stop-resume.ts";

const logOf = (deps: StopResumeDeps) =>
  Effect.gen(function* () {
    const lines: Array<Record<string, unknown>> = [];
    const logger = Logger.make(({ message, fiber }) => {
      if ([message].flat().includes("a machine's threads were resumed"))
        lines.push({ ...fiber.getRef(References.CurrentLogAnnotations) });
    });
    yield* resumeHost(deps, MACHINE).pipe(Effect.provide(Logger.layer([logger])));
    expect(lines).toHaveLength(1);
    return lines[0]!;
  });

describe("the log of a resume that couldn't bring threads back", () => {
  it.effect("names them by id, apart by whether a stop kept work of them", () =>
    Effect.gen(function* () {
      const { deps } = machine(["/clones/widgets-trees/here", "/home/dev/project"], true);
      deps.hosts.stops.keep(MACHINE, ThreadId.make("t-nothing"), "/clones/widgets-trees/nothing", {
        commit: COMMIT,
        caughtUp: false,
        at: 1,
      });
      const line = yield* logOf(deps);
      expect(line).toMatchObject({
        blocked: 2,
        keptOnce: "t-nothing",
        neverKept: "t-refused",
        blockedArchived: 0,
      });
      expect(JSON.stringify(line)).not.toContain("widgets");
    }),
  );

  it.effect("says how many of them are archived", () =>
    Effect.gen(function* () {
      const { deps } = machine(["/clones/widgets-trees/here", "/home/dev/project"], true);
      const threads = yield* deps.store.listThreads;
      const archived = threads.map((thread) =>
        thread.id === "t-nothing" ? { ...thread, parked: true } : thread,
      );
      const line = yield* logOf({ ...deps, store: { listThreads: Effect.succeed(archived) } });
      expect(line).toMatchObject({ blocked: 2, blockedArchived: 1 });
    }),
  );

  it.effect("names nobody when every thread came back", () =>
    Effect.gen(function* () {
      const all = ["worker", "here", "nothing", "refused"].map((n) => `/clones/widgets-trees/${n}`);
      const line = yield* logOf(machine([...all, "/home/dev/project"], true).deps);
      expect(line).toMatchObject({ blocked: 0 });
      expect(line).not.toHaveProperty("keptOnce");
      expect(line).not.toHaveProperty("neverKept");
      expect(line).not.toHaveProperty("blockedArchived");
    }),
  );
});
