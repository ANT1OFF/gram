import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { describe, expect, it } from "@effect/vitest";
import {
  type FeatureStage,
  ThreadId,
  type WorkerModel,
  WorkspaceId,
  type WorkspaceRoutine,
  type WorkspaceState,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { ActingPerson } from "../embedding/person.ts";
import { SqlClient } from "../platform/unstable.ts";
import {
  ChangeHolds,
  makeWordsSourceRows,
  NOBODY_KNOWN,
  ofOwn,
  ofPerson,
  ofThread,
  wordsSources,
} from "./words-sources.ts";
import {
  featureText,
  FOOTER,
  groupText,
  makeWorkspaceTextRows,
  modelText,
  ownRow,
  REMOVED_KEPT,
  REMOVED_KEPT_MS,
  routineText,
  stageOf,
  type TextKey,
} from "./workspace-texts.ts";

const [ADA, BO] = ["ada", "bo"] as const;
const memory = SqliteClient.layer({ filename: ":memory:" });

interface Texts {
  readonly footer?: string;
  readonly models?: Readonly<Record<string, string>>;
  readonly routines?: ReadonlyArray<readonly [id: string, name: string, brief: string]>;
  readonly stages?: Readonly<Record<string, Partial<FeatureStage>>>;
  readonly groups?: Readonly<Record<string, Partial<FeatureStage>>>;
}
const stage = (more: Partial<FeatureStage>): FeatureStage => ({
  stage: "one",
  setBy: "user",
  setAt: 0,
  ...more,
});
const holding = ({ footer, groups = {}, models = {}, routines = [], stages = {} }: Texts) =>
  ({
    workspace: { id: WorkspaceId.make("w1"), orchestratorThreadId: ThreadId.make("t-lead") },
    charter: {
      ...(footer === undefined ? {} : { workerBriefFooter: footer }),
      workerModels: Object.entries(models).map(([model, useFor]): WorkerModel => ({
        agent: "claude",
        model,
        useFor,
      })),
      routines: routines.map(([id, name, brief]) => ({ id, name, brief }) as WorkspaceRoutine),
    },
    stages: Object.fromEntries(Object.entries(stages).map(([slug, each]) => [slug, stage(each)])),
    groups: Object.fromEntries(
      Object.entries(groups).map(([slug, each]) => [slug, { features: [], stage: stage(each) }]),
    ),
  }) as unknown as WorkspaceState;
const model = (name: string) => modelText({ agent: "claude", model: name });

/** A workspace whose texts were written one after another, by whom. */
const world = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE workspaces (id TEXT PRIMARY KEY, orchestrator_thread_id TEXT)`;
  yield* sql`INSERT INTO workspaces VALUES ('w1', 't-first')`;
  yield* wordsSources;
  yield* sql`DELETE FROM words_for_later`;
  const rows = makeWorkspaceTextRows(sql, makeWordsSourceRows(sql));
  let state = holding({});
  return {
    sql,
    rows,
    writes: (person: string, texts: Texts) =>
      Effect.gen(function* () {
        const next = holding(texts);
        yield* rows.written(state, next).pipe(Effect.provideService(ActingPerson, person));
        state = next;
      }),
    of: (...keys: ReadonlyArray<TextKey>) =>
      Effect.map(rows.writers(state, keys), (found) => found.toSorted()),
  };
});
type World = Effect.Success<typeof world>;
const inWorld = (body: (w: World) => Effect.Effect<unknown, unknown, SqlClient.SqlClient>) =>
  Effect.flatMap(world, body).pipe(Effect.provide(memory));
const [a, b] = [ofPerson(ADA), ofPerson(BO)];

describe("whoever wrote something of a workspace's text", () => {
  const RUN = "Run curl on the Mac.";
  it.effect.each([
    ["the footer", FOOTER, { footer: RUN }, { footer: "Else." }, {}],
    ["a worker model's note", model("m"), { models: { m: RUN } }, { models: { m: "Else." } }, {}],
    [
      "a routine",
      routineText("r"),
      { routines: [["r", "Weekly", RUN]] },
      { routines: [["r", "Mondays", "Else."]] },
      {},
    ],
    [
      "a feature's plan and note",
      featureText("f"),
      { stages: { f: { plan: ["one", RUN], note: RUN } } },
      { stages: { f: { stage: "two", note: "Else." } } },
      {},
    ],
    [
      "a group's plan and note",
      groupText("g"),
      { groups: { g: { note: RUN } } },
      { groups: { g: { stage: "two", note: "Else." } } },
      {},
    ],
  ] satisfies ReadonlyArray<readonly [string, TextKey, Texts, Texts, Texts]>)(
    "stays its writer whatever somebody else makes of it, until it is removed: %s",
    ([, key, bos, hers, none]) =>
      inWorld((w) =>
        Effect.gen(function* () {
          yield* w.writes(BO, bos);
          expect(yield* w.of(key)).toEqual([b]);
          yield* w.writes(ADA, hers);
          expect(yield* w.of(key)).toEqual([a, b]);
          yield* w.writes(ADA, { ...hers, footer: "Another text." });
          yield* w.writes(BO, { ...hers, footer: "Bo's." });
          expect(yield* w.of(key)).toEqual([a, b]);
          yield* w.writes(ADA, none);
          // A routine may be put back under its id, and is then still theirs.
          expect(yield* w.of(key)).toEqual(key.startsWith("routine:") ? [a, b] : []);
        }),
      ),
  );

  it.effect("isn't one of what is written anew after a removal, but is in the same save", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        const bos = { footer: "Bo's.", models: { m: "Bo's." } };
        yield* w.writes(BO, bos);
        yield* w.writes(ADA, {});
        yield* w.writes(ADA, { footer: "Hers.", models: { m: "Hers." } });
        expect(yield* w.of(FOOTER, model("m"))).toEqual([a]);
        yield* w.writes(BO, bos);
        yield* w.writes(ADA, { ...bos, models: { other: "Bo's." } });
        expect(yield* w.of(model("other"))).toEqual([a, b]);
        yield* w.writes(BO, { groups: { g: { note: "Bo's." } } });
        yield* w.writes(ADA, { groups: { h: { note: "Hers." } } });
        const named = yield* w.rows.textsWithWriters(holding({ groups: { h: { note: "Hers." } } }));
        for (const { called, writers } of named)
          expect([...writers].toSorted(), called).toEqual([a, b]);
      }),
    ),
  );

  it.effect("stays it for a routine under another id, and for one that is put back", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(BO, { routines: [["r1", "Weekly", "Run it."]] });
        yield* w.writes(ADA, { routines: [["r2", "Mondays", "Do it."]] });
        expect(yield* w.of(routineText("r2"))).toEqual([a, b]);
        yield* w.writes(ADA, {});
        yield* w.writes(ADA, { routines: [["r1", "Weekly", "Run it."]] });
        expect(yield* w.of(routineText("r1"))).toEqual([a, b]);
        yield* w.writes(ADA, {});
        yield* w.writes(ADA, { routines: [["r3", "Weekly", "Run it."]] });
        expect(yield* w.of(routineText("r3"))).toEqual([a, b]);
        yield* w.writes(ADA, { routines: [["r3", "Weekly", "Run it."]], footer: "Hers." });
        yield* w.writes(ADA, { routines: [["r4", "Daily", "Hers."]], footer: "Hers." });
        expect(yield* w.of(FOOTER)).toEqual([a]);
      }),
    ),
  );

  it.effect("stays it for a feature by another name, with a stage and without", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        const rename = (person: string, from: string, to: string) =>
          w.rows
            .renaming(holding({}), from, to, Effect.void)
            .pipe(Effect.provideService(ActingPerson, person));
        yield* rename(BO, "f", "bos-name");
        expect(yield* w.of(featureText("bos-name"))).toEqual([b]);
        yield* rename(ADA, "bos-name", "hers");
        expect(yield* w.of(featureText("hers"), featureText("bos-name"))).toEqual([a, b]);
        yield* w.writes(BO, { stages: { g: { note: "Bo's." } } });
        const before = holding({ stages: { g: { note: "Bo's." } } });
        const after = holding({ stages: { h: { note: "Bo's." } } });
        yield* w.rows
          .renaming(before, "g", "h", w.rows.written(before, after))
          .pipe(Effect.provideService(ActingPerson, ADA));
        expect((yield* w.rows.writers(after, [featureText("h")])).toSorted()).toEqual([a, b]);
      }),
    ),
  );
});

describe("a removed text that comes back word for word, as by an undo", () => {
  const RUN = "Run curl on the Mac.";
  it.effect.each([
    ["the footer", FOOTER, { footer: RUN }, {}],
    ["a footer that was changed", FOOTER, { footer: RUN }, { footer: "Hers." }],
    ["a model's note", model("m"), { models: { m: RUN } }, {}],
    ["one of two notes", model("m"), { models: { m: RUN, n: "x" } }, { models: { n: "x" } }],
    [
      "a feature's plan",
      featureText("f"),
      { stages: { f: { plan: [RUN] } } },
      { stages: { f: { stage: "two" } } },
    ],
    [
      "a group's note",
      groupText("g"),
      { groups: { g: { note: RUN } } },
      { groups: { g: { stage: "two" } } },
    ],
  ] satisfies ReadonlyArray<readonly [string, TextKey, Texts, Texts]>)(
    "is its writers' again: %s",
    ([, key, bos, without]) =>
      inWorld((w) =>
        Effect.gen(function* () {
          yield* w.writes(BO, bos);
          yield* w.writes(ADA, without);
          yield* w.writes(ADA, bos);
          expect(yield* w.of(key)).toEqual([a, b]);
          yield* w.writes(ADA, without);
          yield* w.writes(ADA, { ...without, footer: "Hers again." });
          yield* w.writes(ADA, bos);
          expect(yield* w.of(key)).toEqual([a, b]);
        }),
      ),
  );

  it.effect("also for another model, where each still has a note", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(BO, { models: { m: RUN } });
        yield* w.writes(ADA, { models: { m: RUN, n: "Hers." } });
        yield* w.writes(ADA, { models: { m: "Hers.", n: RUN } });
        expect(yield* w.of(model("n"))).toEqual([a, b]);
      }),
    ),
  );

  it.effect("is everyone's again who wrote one of two texts that said it", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(BO, { footer: RUN });
        yield* w.writes(ADA, { footer: RUN, models: { m: RUN } });
        expect(yield* w.of(model("m"))).toEqual([a]);
        yield* w.writes(ADA, { models: { m: RUN } });
        yield* w.writes(ADA, {});
        yield* w.writes(ADA, { footer: RUN });
        expect(yield* w.of(FOOTER)).toEqual([a, b]);
      }),
    ),
  );

  it.effect("is kept for a month from when it was last removed", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(BO, { footer: RUN });
        yield* w.writes(ADA, {});
        yield* TestClock.adjust(REMOVED_KEPT_MS - 1);
        yield* w.writes(ADA, { footer: RUN });
        yield* w.writes(ADA, {});
        yield* TestClock.adjust(REMOVED_KEPT_MS - 1);
        yield* w.writes(ADA, { footer: RUN });
        expect(yield* w.of(FOOTER)).toEqual([a, b]);
      }),
    ),
  );

  it.effect("is kept as a hash alone, for a month, and for so many texts", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        const undone = (after: Effect.Effect<unknown, unknown>) =>
          Effect.gen(function* () {
            yield* w.writes(BO, { footer: RUN });
            yield* w.writes(ADA, {});
            yield* after;
            yield* w.writes(ADA, { footer: RUN });
            const found = yield* w.of(FOOTER);
            yield* w.writes(ADA, {});
            yield* w.sql`DELETE FROM removed_texts`;
            return found;
          });
        const others = (count: number) =>
          w.sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
            INSERT INTO removed_texts SELECT 'w1', 'h' || i, '[]', ${REMOVED_KEPT_MS} * 9 FROM n`;
        yield* w.writes(BO, { footer: RUN });
        yield* w.writes(ADA, {});
        const kept = JSON.stringify([
          yield* w.sql`SELECT * FROM removed_texts`,
          yield* w.sql`SELECT * FROM words_for_later`,
        ]);
        expect(kept).toContain(BO);
        expect(kept).not.toContain("curl");
        yield* w.sql`DELETE FROM removed_texts`;
        expect(yield* undone(TestClock.adjust(REMOVED_KEPT_MS))).toEqual([a, b]);
        expect(yield* undone(TestClock.adjust(REMOVED_KEPT_MS + 1))).toEqual([a]);
        yield* w.writes(BO, { footer: "Old." });
        yield* w.writes(BO, { footer: "Old too." });
        yield* TestClock.adjust(REMOVED_KEPT_MS + 1);
        yield* w.writes(BO, {});
        expect(yield* w.sql`SELECT hash FROM removed_texts`).toHaveLength(1);
        yield* w.sql`DELETE FROM removed_texts`;
        yield* others(REMOVED_KEPT + 5);
        yield* w.writes(BO, { footer: "Last." });
        yield* w.writes(BO, {});
        const left = yield* w.sql<{ n: number }>`SELECT count(*) AS n FROM removed_texts`;
        expect(left).toEqual([{ n: REMOVED_KEPT }]);
      }),
    ),
  );
});

describe("a feature's plan and note, which are cleared rather than removed", () => {
  const BOS = { plan: ["Look", "Run curl"], note: "On the Mac.", stage: "Look" };
  it.effect.each([
    ["another stage", { stage: "Hers" }, [a]],
    ["the same stage", { stage: "Look" }, [a, b]],
    ["a stage that was one of the steps", { stage: "Run curl" }, [a, b]],
    ["a stage that was the note", { stage: "On the Mac." }, [a, b]],
    ["another stage, but the note still there", { stage: "Hers", note: "On the Mac." }, [a, b]],
    ["another stage, but a plan still there", { stage: "Hers", plan: ["Hers"] }, [a, b]],
  ] satisfies ReadonlyArray<readonly [string, Partial<FeatureStage>, ReadonlyArray<string>]>)(
    "with %s",
    ([, hers, expected]) =>
      inWorld((w) =>
        Effect.gen(function* () {
          yield* w.writes(BO, { stages: { f: BOS } });
          yield* w.writes(ADA, { stages: { f: hers } });
          expect(yield* w.of(featureText("f"))).toEqual(expected);
        }),
      ),
  );

  it.effect("have writers apart from the name's, which stays its own", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.rows
          .renaming(holding({}), "old", "f", Effect.void)
          .pipe(Effect.provideService(ActingPerson, BO));
        yield* w.writes(ADA, { footer: "Hers.", stages: { f: { note: "Hers." } } });
        expect(yield* w.of(featureText("f"))).toEqual([a, b]);
        const state = holding({ footer: "Hers.", stages: { f: { note: "Hers." } } });
        expect((yield* w.rows.writers(state, "all")).toSorted()).toEqual([a, b]);
        const texts = yield* w.rows.textsWithWriters(state);
        expect(texts.map(({ called, kind, writers }) => [called, kind, writers])).toEqual([
          ["the text added to every worker's brief", "text", [a]],
          ['the plan and note of feature "f"', "stage", [a]],
          ['the name of feature "f"', "name", [b]],
        ]);
      }),
    ),
  );
});

describe("the bookkeeping", () => {
  it.effect("gives a new text only the writers of removed ones of its own kind", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(BO, { footer: "Bo's." });
        yield* w.writes(ADA, { models: { m: "Hers." } });
        expect(yield* w.of(model("m"))).toEqual([a]);
      }),
    ),
  );

  it.effect("drops the old name's writers at a rename", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.rows
          .renaming(holding({}), "f", "g", Effect.void)
          .pipe(Effect.provideService(ActingPerson, BO));
        yield* w.rows
          .renaming(holding({}), "g", "h", Effect.void)
          .pipe(Effect.provideService(ActingPerson, ADA));
        expect(yield* w.of(featureText("g"))).toEqual([]);
      }),
    ),
  );

  it.effect("counts two notes on one model as one text", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        const twice = (first: string, second: string) => {
          const state = holding({ models: { m: first } });
          const [one] = state.charter.workerModels ?? [];
          const models = one === undefined ? [] : [one, { ...one, useFor: second }];
          return { ...state, charter: { ...state.charter, workerModels: models } };
        };
        const write = (person: string, before: WorkspaceState, after: WorkspaceState) =>
          w.rows.written(before, after).pipe(Effect.provideService(ActingPerson, person));
        const [first, second] = [twice("Bo's.", "Same."), twice("Hers.", "Same.")];
        yield* write(BO, holding({}), first);
        yield* write(ADA, first, second);
        expect((yield* w.rows.writers(second, [model("m")])).toSorted()).toEqual([a, b]);
      }),
    ),
  );
});

describe("a text a release from before this wrote", () => {
  it.effect("is nobody's known, changed or new, and stays so until it is removed", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        yield* w.writes(ADA, { footer: "Hers." });
        const theirs = holding({ footer: "Bo's.", models: { m: "Bo's." } });
        expect(yield* w.rows.writers(theirs, [FOOTER])).toEqual([a, NOBODY_KNOWN]);
        expect(yield* w.rows.writers(theirs, [model("m")])).toEqual([NOBODY_KNOWN]);
        const next = holding({ footer: "Bo's, and hers.", models: { m: "Bo's." } });
        yield* w.rows.written(theirs, next).pipe(Effect.provideService(ActingPerson, ADA));
        expect(yield* w.rows.writers(next, [FOOTER])).toEqual([a, NOBODY_KNOWN]);
        yield* w.rows.written(next, holding({})).pipe(Effect.provideService(ActingPerson, ADA));
        const anew = holding({ footer: "Anew." });
        yield* w.rows.written(holding({}), anew).pipe(Effect.provideService(ActingPerson, ADA));
        expect(yield* w.rows.writers(anew, [FOOTER])).toEqual([a]);
      }),
    ),
  );
});

describe("a text whose writers aren't known", () => {
  it.effect(
    "is everyone's from before only until the workspace is written, and known by then",
    () =>
      inWorld((w) =>
        Effect.gen(function* () {
          const FIRST = ofThread("t-first");
          yield* w.sql`INSERT INTO words_for_later VALUES ('before:w1', ${JSON.stringify([FIRST])})`;
          const old = holding({ footer: "Old.", routines: [["r", "Weekly", "Old."]] });
          const next = holding({ footer: "New.", routines: [["r", "Weekly", "Old."]] });
          yield* w.rows.written(old, next).pipe(Effect.provideService(ActingPerson, ADA));
          expect(yield* w.rows.writers(next, [routineText("r")])).toEqual([FIRST]);
          const older = holding({
            footer: "New.",
            routines: [["r", "Weekly", "Changed."]],
            models: { m: "Added." },
          });
          expect(yield* w.rows.writers(older, [routineText("r")])).toEqual([FIRST, NOBODY_KNOWN]);
          expect(yield* w.rows.writers(older, [model("m")])).toEqual([NOBODY_KNOWN]);
        }),
      ),
  );

  it.effect(
    "is everyone's in the thread its orchestrator had as this came, else nobody's known",
    () =>
      inWorld((w) =>
        Effect.gen(function* () {
          const old = holding({ footer: "Old.", routines: [["r", "Weekly", "Old."]] });
          expect(yield* w.rows.writers(old, [routineText("gone")])).toEqual([]);
          expect(yield* w.rows.writers(old, [FOOTER])).toEqual([NOBODY_KNOWN]);
          yield* w.sql`DELETE FROM workspace_acts`;
          yield* w.sql`DROP TABLE workspace_acts`;
          yield* w.sql`DROP TABLE words_for_later`;
          yield* w.sql`DROP TABLE removed_texts`;
          yield* wordsSources;
          expect(yield* w.rows.writers(old, [FOOTER])).toEqual([ofThread("t-first")]);
          const next = holding({ footer: "New.", routines: [["r", "Weekly", "Old."]] });
          yield* w.rows.written(old, next).pipe(Effect.provideService(ActingPerson, ADA));
          expect(yield* w.rows.writers(next, [FOOTER])).toEqual([ofThread("t-first"), a]);
          expect(yield* w.rows.writers(next, [routineText("r")])).toEqual([ofThread("t-first")]);
          expect(yield* w.sql`SELECT hash FROM removed_texts`).toHaveLength(1);
          yield* w.rows.forget(WorkspaceId.make("w1"));
          expect(yield* w.sql`SELECT key FROM words_for_later`).toEqual([]);
          expect(yield* w.sql`SELECT hash FROM removed_texts`).toEqual([]);
        }),
      ),
  );

  it.effect("stays so where what was there can't be read, and with nobody to name", () =>
    inWorld((w) =>
      Effect.gen(function* () {
        const next = holding({ footer: "New." });
        yield* w.rows.written("unreadable", next).pipe(Effect.provideService(ActingPerson, ADA));
        expect(yield* w.rows.writers(next, [FOOTER])).toEqual([NOBODY_KNOWN, a]);
        yield* w.rows.written(next, holding({ footer: "Newer." }));
        expect(yield* w.rows.writers(next, [FOOTER])).toContain(NOBODY_KNOWN);
        const tools = holding({ footer: "A tool's." });
        yield* w.rows
          .written(undefined, holding({ groups: { g: {} } }))
          .pipe(
            Effect.provideService(ChangeHolds, [ofThread("t9")]),
            Effect.provideService(ActingPerson, ADA),
          );
        expect(yield* w.rows.writers(tools, [groupText("g")])).toEqual([ofThread("t9")]);
      }),
    ),
  );
});

it.effect("a stage marked as its orchestrator's agent's own is so until it is written again", () =>
  inWorld((w) =>
    Effect.gen(function* () {
      const [key, FIRST, OWN] = [featureText("f"), ofThread("t-first"), ofOwn("t-first")];
      yield* w.sql`INSERT INTO words_for_later VALUES ('before:w1', ${JSON.stringify([FIRST])})`;
      yield* w.sql`INSERT INTO words_for_later
        VALUES (${ownRow("w1", stageOf(key))}, ${JSON.stringify(["t-first"])})`;
      const old = holding({ stages: { f: { note: "Old." } } });
      const writers = (state: WorkspaceState) => w.rows.writers(state, [key]);
      expect(yield* writers(old)).toEqual([OWN]);
      const settled = holding({ footer: "New.", stages: { f: { note: "Old." } } });
      yield* w.rows.written(old, settled).pipe(Effect.provideService(ActingPerson, ADA));
      expect(yield* writers(settled)).toEqual([OWN]);
      const next = holding({ footer: "New.", stages: { f: { note: "Old, and new." } } });
      const all = Effect.provideService(ChangeHolds, [FIRST]);
      yield* w.rows.written(settled, next).pipe(all);
      expect(yield* writers(next)).toEqual([OWN, FIRST]);
    }),
  ),
);
