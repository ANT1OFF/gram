import { describe, expect, it } from "@effect/vitest";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { childrenOf, type ProcessRow } from "../ports/pure.ts";
import type { PortScan } from "../ports/scan.ts";
import { makeAdmission } from "./admission.ts";
import { detachedWork } from "./detached-work.ts";
import { stopOn } from "./stop.ts";

const HOST = 100;
const AGENT = 110;
const SHELL = 200;

const row = (pid: number, ppid: number, command: string, pgid = pid): ProcessRow => ({
  pid,
  ppid,
  pgid,
  tpgid: SHELL,
  command,
});

/** A sweep of a host with an agent and one terminal shell at its prompt, and `more` beside them. */
const sweep = (
  more: ReadonlyArray<ProcessRow> = [],
  listening: ReadonlyArray<readonly [number, ReadonlyArray<number>]> = [],
): PortScan => {
  const rows = new Map(
    [
      row(1, 0, "/sbin/init"),
      row(HOST, 1, "node gram-host.js run"),
      row(AGENT, HOST, "opencode serve --port 0"),
      row(SHELL, HOST, "bash"),
      ...more,
    ].map((each) => [each.pid, each]),
  );
  return { processes: rows, children: childrenOf(rows), listening: new Map(listening) };
};

describe("detachedWork", () => {
  it("finds nothing on a host whose terminal is at its prompt and whose agents listen alone", () => {
    expect(detachedWork(sweep([], [[AGENT, [41_000]]]), HOST, [SHELL])).toBe(0);
  });

  it("counts a job a terminal left running in the background", () => {
    const build = row(300, SHELL, "npm run build", 300);
    expect(detachedWork(sweep([build]), HOST, [SHELL])).toBe(1);
  });

  it("counts a server that listens under an agent's tool, or left behind with its parent gone", () => {
    const underTool = row(310, AGENT, "vite --port 5173");
    const orphan = row(320, 1, "python -m http.server 8000");
    expect(
      detachedWork(
        sweep(
          [underTool, orphan],
          [
            [310, [5173]],
            [320, [8000]],
          ],
        ),
        HOST,
        [SHELL],
      ),
    ).toBe(2);
  });

  it("can't tell when the machine couldn't be swept", () => {
    expect(detachedWork(undefined, HOST, [SHELL])).toBeUndefined();
    expect(detachedWork({ listening: new Map(), children: new Map() }, HOST, [SHELL])).toBe(
      undefined,
    );
  });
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
