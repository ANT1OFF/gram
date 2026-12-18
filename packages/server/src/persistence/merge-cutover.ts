import { fieldsOf } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

const approvalTarget = (json: string) => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return "unknown";
  }
  const card = fieldsOf(value);
  const kind = card.get("kind");
  if (kind === "question" || kind === "plan") return undefined;
  const name = card.get("toolName");
  if (kind !== "approval" || typeof name !== "string") return "unknown";
  const tool = name.replace(/^mcp__gram__/, "");
  if (tool !== "pr.merge" && tool !== "merge_when_ready" && tool !== "set_auto_merge")
    return undefined;
  const input = fieldsOf(card.get("input"));
  if (tool !== "pr.merge" && input.get("enabled") === false) return undefined;
  const pr = input.get("pr");
  const target = typeof pr === "object" ? fieldsOf(pr) : input;
  let repo = target.get("repo");
  let number = typeof pr === "number" ? pr : target.get("number");
  if (typeof pr === "string") {
    const ref =
      /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(pr.trim()) ??
      /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/.exec(pr.trim());
    if (!ref) return "unknown";
    repo = ref[1];
    number = Number(ref[2]);
  }
  return typeof repo === "string" &&
    /^[\w.-]+\/[\w.-]+$/.test(repo) &&
    typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
    ? { repo, number }
    : "unknown";
};

/**
 * 0027 changes the SQL contract at the point where reading an intent without its grant would
 * amount to manual permission. Even statements prepared before cutover must fail on reuse.
 * Keep old cards for cut-at-boot. Only unresolved merge approvals need a store-wide barrier.
 */
export const mergeWriterCutover = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE threads RENAME COLUMN data TO thread_json`;
  yield* sql`ALTER TABLE requests RENAME TO pending_requests`;
  yield* sql`ALTER TABLE merge_fences RENAME COLUMN data TO launch`;
  yield* sql`ALTER TABLE pr_merge_decisions RENAME COLUMN authorization TO grant_id`;
  yield* sql`ALTER TABLE pr_merge_requests RENAME COLUMN at TO reserved_at`;
  yield* sql`ALTER TABLE pr_merge_requests ADD COLUMN holder_id TEXT`;
  yield* sql`CREATE TABLE pr_merge_landed (
    repo TEXT NOT NULL COLLATE NOCASE, number INTEGER NOT NULL, PRIMARY KEY (repo, number)
  ) WITHOUT ROWID`;
  const unmatched = yield* sql<{
    thread_id: string;
    id: string;
    created_at: number;
    request: string;
  }>`SELECT thread_id,id,created_at,request FROM pending_requests p
    WHERE NOT EXISTS (SELECT 1 FROM pr_merge_requests r
      WHERE r.thread_id = p.thread_id AND r.request_id = p.id)`;
  for (const card of unmatched) {
    const target = approvalTarget(card.request);
    if (target === undefined) continue;
    if (target === "unknown")
      yield* sql`INSERT OR IGNORE INTO pr_merge_decision_marks (key, at, detail)
        VALUES ('uncertain', ${card.created_at}, '["unresolved merge approval at upgrade"]')`;
    else
      yield* sql`INSERT INTO pr_merge_requests (thread_id,request_id,repo,number,reserved_at)
        VALUES (${card.thread_id},${card.id},${target.repo},${target.number},${card.created_at})`;
  }
  yield* sql`INSERT OR IGNORE INTO pr_merge_decisions (repo, number, kind, actor, at)
    SELECT repo, number, 'uncertain', 'interrupted', reserved_at FROM pr_merge_requests`;
});

export const clearBootRequests = (sql: SqlClient.SqlClient, gone: (id: string) => boolean) =>
  Effect.gen(function* () {
    const owners = yield* sql<{ holder_id: string }>`SELECT DISTINCT holder_id
      FROM pr_merge_requests WHERE holder_id IS NOT NULL`;
    for (const { holder_id } of owners)
      if (gone(holder_id))
        yield* sql`UPDATE pr_merge_requests SET holder_id = NULL WHERE holder_id = ${holder_id}`;
    yield* sql`INSERT INTO pr_merge_decisions (repo, number, kind, actor, at)
      SELECT repo, number, 'uncertain', 'interrupted', reserved_at
      FROM pr_merge_requests WHERE holder_id IS NULL
      ON CONFLICT (repo, number) DO UPDATE SET kind = 'uncertain', actor = 'interrupted',
        grant_id = NULL WHERE kind NOT IN ('held', 'declined', 'stopped')`;
    yield* sql`DELETE FROM pr_merge_requests WHERE holder_id IS NULL`;
    yield* sql`DELETE FROM pending_requests WHERE NOT EXISTS (SELECT 1 FROM pr_merge_requests r
      WHERE r.thread_id = pending_requests.thread_id AND r.request_id = pending_requests.id)`;
  });
