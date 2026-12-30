import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import { SqlClient } from "../platform/unstable.ts";
import { ORCHESTRATION_EVENTS_KEPT_MS } from "./history-prune.ts";
import { featureText, groupText, ownRow, stageOf } from "./workspace-texts.ts";

const parsed = (json: string): unknown => {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};
const at = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;
const entries = (value: unknown): ReadonlyArray<readonly [string, unknown]> =>
  Predicate.isObject(value) ? Object.entries(value) : [];

/**
 * Marks the stages an orchestrator's own agent set, plan and note included, before their writers were
 * kept apart from everyone's in its thread (`ownRow`).
 *
 * `setBy` alone doesn't say so: it names who set the stage last, and a plan stays from before unless
 * they gave another. So the workspace's log has to show that nobody else set this one. It goes back
 * `ORCHESTRATION_EVENTS_KEPT_MS`, and a plan in a workspace older than that isn't marked. Nor is
 * anything from before the thread that holds the workspace now, or that another orchestrator may
 * have set since, nor a feature that had another name.
 */
export const ownStages = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const logFrom = (yield* Clock.currentTimeMillis) - ORCHESTRATION_EVENTS_KEPT_MS;
  const workspaces = yield* sql<{
    id: string;
    holder: string;
    since: number;
    createdAt: number;
    data: string;
  }>`SELECT w.id, t.id AS holder, t.created_at AS since, w.created_at AS "createdAt", w.data
    FROM workspaces w JOIN threads t ON t.id = w.orchestrator_thread_id`;
  const seated = [
    ...(yield* sql<{ id: string; data: string }>`SELECT id, thread_json AS data FROM threads`),
    ...(yield* sql<{ id: string; data: string }>`SELECT thread_id AS id, data FROM closed_threads`),
  ].flatMap(({ data, id }) => {
    const thread = parsed(data);
    return at(thread, "role") === "orchestrator"
      ? [{ id, workspace: at(thread, "workspaceId"), createdAt: Number(at(thread, "createdAt")) }]
      : [];
  });
  for (const { createdAt, data, holder, id, since } of workspaces) {
    const another = seated.some(
      (each) => each.id !== holder && each.workspace === id && !(each.createdAt <= Number(since)),
    );
    if (another) continue;
    const events = (yield* sql<{ at: number; kind: string; data: string }>`SELECT at, kind, data
      FROM orchestration_events
      WHERE workspace_id = ${id} AND kind IN ('stage', 'featureRenamed')`).map((event) => ({
      at: Number(event.at),
      renamed: event.kind === "featureRenamed",
      said: parsed(event.data),
    }));
    const logged = events.every(({ said }) => said !== undefined);
    if (!logged) continue;
    const own = (of: "feature" | "group", slug: string, stage: unknown) => {
      const setAt = Number(at(stage, "setAt"));
      if (at(stage, "setBy") !== "orchestrator" || !(setAt >= Number(since))) return false;
      if (
        events.some(
          ({ renamed, said }) => renamed && [at(said, "from"), at(said, "to")].includes(slug),
        )
      )
        return false;
      const sets = events.filter(({ renamed, said }) => !renamed && at(said, of) === slug);
      const itsOwn = ({ at: when, said }: (typeof sets)[number]) =>
        at(said, "setBy") === "orchestrator" && when >= Number(since);
      if (!sets.every(itsOwn)) return false;
      if (at(stage, "plan") !== undefined && Number(createdAt) < logFrom) return false;
      return setAt < logFrom || sets.some((each) => each.at === setAt);
    };
    const state = parsed(data);
    const marked = [
      ...entries(at(state, "stages")).flatMap(([slug, stage]) =>
        own("feature", slug, stage) ? [featureText(slug)] : [],
      ),
      ...entries(at(state, "groups")).flatMap(([slug, group]) =>
        own("group", slug, at(group, "stage")) ? [groupText(slug)] : [],
      ),
    ];
    for (const key of marked)
      yield* sql`INSERT INTO words_for_later (key, sources)
        VALUES (${ownRow(id, stageOf(key))}, ${JSON.stringify([holder])})
        ON CONFLICT (key) DO UPDATE SET sources = excluded.sources`;
  }
});
