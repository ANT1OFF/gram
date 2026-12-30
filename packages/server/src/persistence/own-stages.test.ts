import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { SqlClient } from "../platform/unstable.ts";
import { DAY_MS } from "../zone-time.ts";
import { ownStages } from "./own-stages.ts";

const NOW = 400 * DAY_MS;
const T0 = NOW - 10 * DAY_MS;
interface Told {
  readonly at: number;
  readonly kind?: string;
  readonly data: object;
}
const byAgent = (at: number, slug: object = { feature: "billing" }): Told => ({
  at,
  data: { ...slug, stage: "one", setBy: "orchestrator" },
});
const byUser = (at: number): Told => ({
  at,
  data: { feature: "billing", stage: "one", setBy: "user" },
});
const STAGE = { stage: "one", setBy: "orchestrator", setAt: T0 + 5 };
const PLAN = { ...STAGE, plan: ["one", "two"] };

const thread = (id: string, createdAt: number) =>
  JSON.stringify({ id, role: "orchestrator", workspaceId: "w", createdAt });

/** The marks made in a workspace whose orchestrator came at T0, or `since`, by key. */
const marked = (given: {
  readonly state: object;
  readonly log?: ReadonlyArray<Told>;
  readonly createdAt?: number;
  readonly since?: number;
  readonly others?: ReadonlyArray<{ readonly closed: boolean; readonly createdAt: number }>;
}) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE workspaces
      (id TEXT, orchestrator_thread_id TEXT, created_at INTEGER, data TEXT)`;
    yield* sql`CREATE TABLE threads (id TEXT, created_at INTEGER, thread_json TEXT)`;
    yield* sql`CREATE TABLE closed_threads (thread_id TEXT, data TEXT)`;
    yield* sql`CREATE TABLE orchestration_events
      (workspace_id TEXT, at INTEGER, kind TEXT, data TEXT)`;
    yield* sql`CREATE TABLE words_for_later (key TEXT PRIMARY KEY, sources TEXT NOT NULL)`;
    yield* sql`INSERT INTO workspaces
      VALUES ('w', 'lead', ${given.createdAt ?? T0 - 1}, ${JSON.stringify(given.state)})`;
    yield* sql`INSERT INTO threads VALUES ('lead', ${given.since ?? T0}, ${thread("lead", given.since ?? T0)})`;
    for (const [index, { closed, createdAt }] of (given.others ?? []).entries()) {
      const id = `other-${index}`;
      yield* closed
        ? sql`INSERT INTO closed_threads VALUES (${id}, ${thread(id, createdAt)})`
        : sql`INSERT INTO threads VALUES (${id}, ${createdAt}, ${thread(id, createdAt)})`;
    }
    for (const { at, data, kind = "stage" } of given.log ?? [])
      yield* sql`INSERT INTO orchestration_events
        VALUES ('w', ${at}, ${kind}, ${JSON.stringify(data)})`;
    yield* ownStages;
    const rows = yield* sql<{ key: string; sources: string }>`SELECT * FROM words_for_later`;
    return rows.map(({ key, sources }) => [key, sources]);
  }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })));

const MARK = [["text:w:own:stage:feature:billing", '["lead"]']];
const billing = (stage: object) => ({ stages: { billing: stage } });

it.effect.each<readonly [string, Parameters<typeof marked>[0]]>([
  ["a stage", { state: billing(STAGE), log: [byAgent(T0 + 5)] }],
  ["a plan set in several goes", { state: billing(PLAN), log: [byAgent(T0 + 1), byAgent(T0 + 5)] }],
  [
    "a stage without a plan in a workspace older than its log",
    { state: billing(STAGE), log: [byAgent(T0 + 5)], createdAt: 1 },
  ],
  [
    "a stage without a plan from before its log",
    { state: billing({ ...STAGE, setAt: 2 }), createdAt: 1, since: 1 },
  ],
  [
    "one set after an earlier orchestrator was closed",
    {
      state: billing(PLAN),
      log: [byAgent(T0 + 5)],
      others: [{ closed: true, createdAt: T0 - 1 }],
    },
  ],
])("marks %s that the orchestrator's own agent alone set", ([, given]) =>
  Effect.gen(function* () {
    expect(yield* marked(given)).toEqual(MARK);
  }),
);

it.effect("marks a group's the same way, and not its name", () =>
  Effect.gen(function* () {
    const group = { group: "release" };
    const state = { groups: { release: { features: ["billing"], stage: STAGE } } };
    expect(yield* marked({ state, log: [byAgent(T0 + 5, group)] })).toEqual([
      ["text:w:own:stage:group:release", '["lead"]'],
    ]);
  }),
);

it.effect.each<readonly [string, Parameters<typeof marked>[0]]>([
  ["a person set", { state: billing({ ...STAGE, setBy: "user" }), log: [byUser(T0 + 5)] }],
  [
    "a person gave the plan that its agent moved on",
    { state: billing(PLAN), log: [byUser(T0 + 1), byAgent(T0 + 5)] },
  ],
  [
    "a person set before the log",
    { state: billing({ ...STAGE, setAt: 2, setBy: "user" }), createdAt: 1, since: 1 },
  ],
  [
    "is from before the log, and before the thread that holds the workspace now",
    { state: billing({ ...STAGE, setAt: 2 }), createdAt: 1 },
  ],
  ["the log says nothing of", { state: billing(PLAN) }],
  ["the log has only an earlier set of", { state: billing(PLAN), log: [byAgent(T0 + 1)] }],
  [
    "has a plan from before the log may go back",
    { state: billing(PLAN), log: [byAgent(T0 + 5)], createdAt: 1 },
  ],
  [
    "is from before the thread that holds the workspace now",
    { state: billing({ ...STAGE, setAt: T0 - 5 }), log: [byAgent(T0 - 5)] },
  ],
  [
    "an earlier orchestrator gave the plan of",
    { state: billing(PLAN), log: [byAgent(T0 - 5), byAgent(T0 + 5)] },
  ],
  [
    "another orchestrator, closed now, may have set",
    {
      state: billing(STAGE),
      log: [byAgent(T0 + 5)],
      others: [{ closed: true, createdAt: T0 + 1 }],
    },
  ],
  [
    "had another name",
    {
      state: billing(STAGE),
      log: [
        byAgent(T0 + 5),
        { at: T0 + 2, kind: "featureRenamed", data: { from: "mail", to: "billing" } },
      ],
    },
  ],
])("leaves one that %s as everyone's", ([, given]) =>
  Effect.gen(function* () {
    expect(yield* marked(given)).toEqual([]);
  }),
);
