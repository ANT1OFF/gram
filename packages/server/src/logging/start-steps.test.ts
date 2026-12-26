import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { statementObservers } from "../persistence/writer-worker.ts";
import { makeStartSteps } from "./start-steps.ts";

class First extends Context.Service<First, { readonly name: string }>()("test/First") {}
class Second extends Context.Service<Second, { readonly name: string }>()("test/Second") {}

/** A clock the layers move themselves, so no test waits. */
const clock = () => {
  let at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => at);
  return (ms: number) => Effect.sync(() => void (at += ms));
};

const ran = (ms: number, sql = "SELECT 1", params: ReadonlyArray<unknown> = []) => {
  for (const observe of statementObservers) observe({ sql, params: [...params], ms });
};

afterEach(() => vi.restoreAllMocks());

describe("start steps", () => {
  it("reports each slow step by its own time, without what it is provided with", async () => {
    const takes = clock();
    const start = makeStartSteps();
    await Effect.runPromise(takes(400));
    start.loaded();
    const first = start.step("first", Layer.effect(First, Effect.as(takes(250), { name: "a" })));
    const second = start.step(
      "second",
      Layer.effect(
        Second,
        Effect.gen(function* () {
          yield* takes(120);
          return { name: `${(yield* First).name}b` };
        }),
      ),
    );
    const quick = start.step("quick", Layer.effectDiscard(takes(5)));

    const name = await Effect.runPromise(
      Effect.map(Second, (built) => built.name).pipe(
        Effect.provide(quick.pipe(Layer.provideMerge(second), Layer.provideMerge(first))),
      ),
    );

    expect(name).toBe("ab");
    expect(start.report()).toMatchObject({
      startMs: 775,
      loadedMs: 400,
      steps: { first: { at: 650, ms: 250 }, second: { at: 770, ms: 120 } },
    });
    expect(Object.keys(start.report().steps)).toEqual(["first", "second"]);
  });

  it("builds a layer used in two places once", async () => {
    const start = makeStartSteps();
    let built = 0;
    const shared = Layer.effect(
      First,
      Effect.sync(() => ({ name: String(++built) })),
    );
    await Effect.runPromise(
      Effect.void.pipe(
        Effect.provide(Layer.mergeAll(start.step("one", shared), start.step("two", shared))),
      ),
    );
    start.report();
    expect(built).toBe(1);
  });

  it("counts the database's statements until the report, and none after", () => {
    const before = statementObservers.size;
    const start = makeStartSteps();
    ran(1.5);
    ran(2.6);
    expect(start.report()).toMatchObject({ statements: 2, statementsMs: 4 });
    ran(100);
    expect(start.report()).toMatchObject({ statements: 2, statementsMs: 4 });
    expect(statementObservers.size).toBe(before);
  });

  it("names the statements that took longest in all, by their text and never a value", () => {
    const start = makeStartSteps();
    ran(99);
    for (let time = 0; time < 3; time += 1)
      ran(50, "SELECT data\n  FROM threads WHERE id = ?", ["a private title"]);
    ran(400, `SELECT ${"x".repeat(300)}`);
    const { slowStatements } = start.report();
    expect(slowStatements).toEqual([
      { sql: `SELECT ${"x".repeat(153)}`, times: 1, ms: 400 },
      { sql: "SELECT data FROM threads WHERE id = ?", times: 3, ms: 150 },
    ]);
    expect(JSON.stringify(start.report())).not.toContain("private");
  });
});
