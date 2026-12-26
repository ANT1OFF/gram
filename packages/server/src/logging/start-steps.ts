import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { statementObservers } from "../persistence/writer-worker.ts";

const SLOW_STEP_MS = 100;

const SLOW_STATEMENTS = 8;

const SQL_CHARS = 160;

const now = (): number => Math.round(performance.now());

/** How long a start took and on what, every time in ms and counted from the process's own start. */
export interface StartReport {
  /** Until now. */
  readonly startMs: number;
  /** Until the server's code had loaded, before any of it ran. */
  readonly loadedMs: number;
  /** Processor time of this process, its other threads' included. */
  readonly cpuMs: number;
  /** Database statements run, and how long the database took over them. */
  readonly statements: number;
  readonly statementsMs: number;
  /** The statements that took 100 ms or more in all, slowest first: their text, never a value. */
  readonly slowStatements: ReadonlyArray<{
    readonly sql: string;
    readonly times: number;
    readonly ms: number;
  }>;
  /** The steps that took longest to build, in the order they ended: when each ended, and its ms. */
  readonly steps: Readonly<Record<string, { readonly at: number; readonly ms: number }>>;
}

/** Notes how a start goes, until its report. */
export const makeStartSteps = () => {
  let loadedMs = 0;
  const steps = new Map<string, { readonly at: number; readonly ms: number }>();
  let statements = 0;
  let statementsMs = 0;
  const bySql = new Map<string, { times: number; ms: number }>();
  const observe = ({ sql, ms }: { readonly sql: string; readonly ms: number }) => {
    statements += 1;
    statementsMs += ms;
    const same = bySql.get(sql) ?? { times: 0, ms: 0 };
    bySql.set(sql, { times: same.times + 1, ms: same.ms + ms });
  };
  statementObservers.add(observe);

  return {
    /** The server's code has loaded: said once, by the entry, before it does anything. */
    loaded: (): void => {
      loadedMs = now();
    },
    /** `layer`, noting how long it takes to build once what it is provided with is there. */
    step: <ROut, E, RIn>(
      name: string,
      layer: Layer.Layer<ROut, E, RIn>,
    ): Layer.Layer<ROut, E, RIn> =>
      Layer.fromBuild((memoMap, scope) =>
        Effect.suspend(() => {
          const from = now();
          return Layer.buildWithMemoMap(layer, memoMap, scope).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                const at = now();
                if (at - from >= SLOW_STEP_MS) steps.set(name, { at, ms: at - from });
              }),
            ),
          );
        }),
      ),
    /** What the start took. Statements after it aren't counted. */
    report: (): StartReport => {
      statementObservers.delete(observe);
      const { user, system } = process.cpuUsage();
      return {
        startMs: now(),
        loadedMs,
        cpuMs: Math.round((user + system) / 1000),
        statements,
        statementsMs: Math.round(statementsMs),
        slowStatements: [...bySql]
          .filter(([, { ms }]) => ms >= SLOW_STEP_MS)
          .toSorted(([, a], [, b]) => b.ms - a.ms)
          .slice(0, SLOW_STATEMENTS)
          .map(([sql, { times, ms }]) => ({
            sql: sql.replace(/\s+/g, " ").trim().slice(0, SQL_CHARS),
            times,
            ms: Math.round(ms),
          })),
        steps: Object.fromEntries(steps),
      };
    },
  };
};

/** This process's start. */
export const startSteps = makeStartSteps();
