import { describe, expect, it } from "@effect/vitest";
import type { Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { SqlClient } from "../platform/unstable.ts";
import { ThreadStore } from "./thread-store.ts";

const threadOf = (projectId: string, id: string) =>
  ({
    id,
    projectId,
    title: "zebra",
    userNamed: false,
    model: { agent: "claude", model: "opus" },
    mode: "default",
    checkout: { kind: "main", path: "/work/repo" },
    labels: [],
    pinned: false,
    parked: false,
    unread: false,
    createdAt: 1,
    lastActivityAt: 1,
  }) as unknown as Thread;

const withStore = <A, E>(effect: Effect.Effect<A, E, ThreadStore | SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(ThreadStore.layerSqlite(":memory:").pipe(Layer.orDie)));

/** The rows of a thread in every table that names one. */
const rowsOf = (threadId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{ name: string }>`SELECT m.name FROM sqlite_master m
      JOIN pragma_table_info(m.name) c ON c.name = 'thread_id'
      WHERE m.type = 'table' AND m.name NOT LIKE 'message_search%'`;
    const held: Array<string> = [];
    for (const { name } of tables) {
      const rows = yield* sql`SELECT 1 FROM ${sql(name)} WHERE thread_id = ${threadId}`;
      if (rows.length > 0) held.push(name);
    }
    const found = yield* sql`SELECT 1 FROM message_search WHERE thread_id = ${threadId}`;
    return [...held, ...(found.length > 0 ? ["message_search"] : [])].toSorted();
  }).pipe(Effect.orDie);

describe("a thread deleted for good", () => {
  it.effect("erases what a close kept of a thread, and leaves a live one its own", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* ThreadStore;
        const project = yield* store.ensureProject({ root: "/work/repo", name: "repo" });
        const said = (id: string) =>
          Effect.gen(function* () {
            const saying = threadOf(project.id, id);
            yield* store.insertThread(saying);
            yield* store.upsertMessage(saying.id, {
              id: `${id}-m`,
              role: "user",
              parts: [{ type: "text", text: "zebra" }],
            });
            yield* store.updatePlan(saying.id, () => ({
              plan: { goal: id, steps: [], basis: "", updatedAt: 1, updatedBy: "agent" },
              turnPlan: [],
            }));
            return saying.id;
          });
        const closed = yield* said("t-closed");
        const live = yield* said("t-live");
        const before = yield* rowsOf(live);
        expect(before).toEqual(expect.arrayContaining(["messages", "thread_plans"]));
        yield* store.closeThread(closed, 1);
        expect(yield* rowsOf(closed)).toEqual(
          expect.arrayContaining(["closed_messages", "closed_threads", "thread_plans"]),
        );
        for (const id of [closed, closed, live]) yield* store.eraseClosed(id);
        expect(yield* rowsOf(closed)).toEqual([]);
        expect(yield* rowsOf(live)).toEqual(before);
      }),
    ),
  );
});
