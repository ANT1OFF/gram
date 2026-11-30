import { describe, expect, it } from "@effect/vitest";
import { Proc, ProcLive, type ProcOutput } from "@gram/git";
import * as Effect from "effect/Effect";
import { makeAdmission } from "./admission.ts";
import {
  type DetachedSweep,
  detachedOn,
  detachedWork,
  elapsedSeconds,
  parseSweptProcesses,
  sweepForDetached,
  type SweptProcess,
} from "./detached-work.ts";
import { stopOn } from "./stop.ts";

const INIT = 1;
const LAUNCHER = 7;
const HOST = 39;
const AGENT = 110;
const SHELL = 200;
const HOST_AGE = 3_600;

const at = (pid: number, ppid: number, ageSeconds = HOST_AGE): SweptProcess => ({
  pid,
  ppid,
  ageSeconds,
});

/**
 * A machine as a hosted worker's: init, the process that started the host and serves it on
 * loopback, the host, an agent and a terminal shell at its prompt, with `more` beside them.
 */
const sweep = (
  more: ReadonlyArray<SweptProcess> = [],
  listening: ReadonlyArray<readonly [number, ReadonlyArray<number>]> = [],
): DetachedSweep => ({
  processes: new Map(
    [
      at(INIT, 0, HOST_AGE + 20),
      at(LAUNCHER, INIT, HOST_AGE + 10),
      at(HOST, LAUNCHER),
      at(AGENT, HOST, 600),
      at(SHELL, HOST, 600),
      ...more,
    ].map((each) => [each.pid, each]),
  ),
  listening: new Map(listening),
});

const host = { pid: HOST, ageSeconds: HOST_AGE, shells: [SHELL] };

describe("detachedWork", () => {
  it("finds nothing where only the host's agents and what started it listen", () => {
    // The process that started the host serves it on loopback (an egress forwarder, a helper):
    // it is the host's own, and never work left on the machine.
    expect(
      detachedWork(
        sweep(
          [],
          [
            [AGENT, [41_000]],
            [LAUNCHER, [3128, 8765]],
          ],
        ),
        host,
      ),
    ).toBe(0);
  });

  it("finds nothing the machine started before the host, under what started the host", () => {
    expect(detachedWork(sweep([at(60, LAUNCHER, HOST_AGE + 2)]), host)).toBe(0);
  });

  it("counts a job a terminal left running in the background", () => {
    expect(detachedWork(sweep([at(300, SHELL, 120)]), host)).toBe(1);
  });

  it("counts anything running under an agent or a tool, listening or not", () => {
    // A build a tool started and returned from, still the agent's child, which no session says.
    expect(detachedWork(sweep([at(360, AGENT, 300)]), host)).toBe(1);
    expect(detachedWork(sweep([at(360, AGENT, 300), at(361, 360, 290)]), host)).toBe(1);
  });

  it("counts a server listening under an agent's tool, as a listener and as the agent's work", () => {
    expect(detachedWork(sweep([at(310, AGENT, 300)], [[310, [5173]]]), host)).toBe(2);
  });

  it("counts work left behind after the host started, listening or not", () => {
    // A build its shell or tool left running as it ended, taken up by init or by what started the
    // host, or whose parent is gone.
    const left = [at(320, INIT, 900), at(330, LAUNCHER, 900), at(340, 9_999, 900)];
    expect(detachedWork(sweep(left), host)).toBe(3);
    expect(detachedWork(sweep([at(320, INIT, 900)], [[320, [8000]]]), host)).toBe(1);
  });

  it("counts nothing entered from outside the machine's processes", () => {
    expect(detachedWork(sweep([at(350, 0, 5)]), host)).toBe(0);
  });

  it("can't tell when there was no sweep, or the host isn't in it", () => {
    expect(detachedWork(undefined, host)).toBeUndefined();
    expect(detachedWork(sweep(), { ...host, pid: 4_242 })).toBeUndefined();
  });
});

const output = (status: number, stdout: string, extra: Partial<ProcOutput> = {}): ProcOutput => ({
  status,
  stdout,
  stderr: "",
  truncated: false,
  ...extra,
});
const proc = (ps: ProcOutput, lsof: ProcOutput) => ({
  run: (file: string) => Effect.succeed(file === "ps" ? ps : lsof),
});

describe("sweeping the machine for detached work", () => {
  it("reads ps's elapsed times", () => {
    expect(elapsedSeconds("05:02")).toBe(302);
    expect(elapsedSeconds("01:00:00")).toBe(3_600);
    expect(elapsedSeconds("2-03:04:05")).toBe(2 * 86_400 + 3 * 3_600 + 4 * 60 + 5);
    expect(elapsedSeconds("soon")).toBeUndefined();
    expect(parseSweptProcesses("    1     0  01:00\n   39     1  00:30\n")?.get(39)).toEqual({
      pid: 39,
      ppid: 1,
      ageSeconds: 30,
    });
    expect(parseSweptProcesses("    1     0  01:00\n   39     1  ?\n")).toBeUndefined();
    expect(parseSweptProcesses("")).toBeUndefined();
  });

  const PS = "    1     0  01:00\n   39     1  00:30\n";

  it.effect("is unknown unless ps and lsof both ran to the end and were read whole", () =>
    Effect.gen(function* () {
      const quiet = output(1, "");
      expect(yield* sweepForDetached(proc(output(0, PS), quiet) as never, "linux")).toMatchObject({
        listening: new Map(),
      });
      for (const [ps, lsof] of [
        [output(1, ""), quiet],
        [output(0, PS, { truncated: true }), quiet],
        [output(0, PS), output(1, "", { stderr: "lsof: no permission" })],
        [output(0, PS), output(2, "")],
      ] as const)
        expect(yield* sweepForDetached(proc(ps, lsof) as never, "linux")).toBeUndefined();
      expect(yield* sweepForDetached(proc(output(0, PS), quiet) as never, "win32")).toBeUndefined();
    }),
  );

  it.effect("is unknown when the sweep itself fails, never none", () =>
    Effect.gen(function* () {
      const failed = detachedOn(Effect.fail(new Error("ps went away")), () => host);
      expect(yield* failed).toBeUndefined();
    }),
  );
});

const IDLE = { turns: 0, terminals: 0, clones: 0, checks: 0 };

const readied = (detached: number | undefined, force: boolean) =>
  Effect.gen(function* () {
    return yield* stopOn({
      proc: yield* Proc,
      busy: Effect.succeed(IDLE),
      admission: makeAdmission(),
      detached: Effect.succeed(detached),
    }).prepare({ checkouts: [], force });
  }).pipe(Effect.provide(ProcLive));

describe("a host readied to stop, not forced", () => {
  it.effect("is not idle while work runs on it in the background, or that can't be told", () =>
    Effect.gen(function* () {
      for (const detached of [1, undefined]) {
        const prepared = yield* readied(detached, false);
        expect(prepared.idle).toBe(false);
        expect(prepared.note).toContain("background");
      }
      expect((yield* readied(0, false)).idle).toBe(true);
    }),
  );

  it.effect("is stopped all the same when forced", () =>
    Effect.gen(function* () {
      expect((yield* readied(1, true)).idle).toBe(true);
    }),
  );
});
