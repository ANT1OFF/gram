import * as Effect from "effect/Effect";
import { SqlClient } from "../platform/unstable.ts";

const AGENTS_KEPT_BY_BASELINE = ["claude", "codex"] as const;
const AGENTS_KEPT_SINCE_0024 = ["claude", "codex", "opencode", "grok", "antigravity"] as const;

const projection = (row: string, agents: ReadonlyArray<string>) => {
  const body = `CASE WHEN json_valid(${row}.message) THEN ${row}.message ELSE '{}' END`;
  const conflict = `(json_type(${body}, '$.metadata.modelConflict') IS NOT NULL
    AND json_type(${body}, '$.metadata.modelConflict') != 'false')`;
  const base = `json_object('metadata', json_object(
    'agent', CASE WHEN json_extract(${body}, '$.metadata.agent') IN (${agents.map((agent) => `'${agent}'`).join(", ")})
      THEN json_extract(${body}, '$.metadata.agent') END,
    'model', CASE WHEN json_type(${body}, '$.metadata.model') = 'text'
      AND NOT ${conflict}
      THEN NULLIF(json_extract(${body}, '$.metadata.model'), '') END))`;
  const marked = `CASE WHEN ${conflict} THEN json_set(${base}, '$.metadata.modelConflict', 1) ELSE ${base} END`;
  const main = `CASE WHEN json_type(${body}, '$.metadata.agentSessionId') = 'text'
    THEN json_set(${marked}, '$.metadata.agentSessionId', json_extract(${body}, '$.metadata.agentSessionId'))
    ELSE ${marked} END`;
  return `CASE WHEN ${row}.role = 'assistant' THEN
    CASE WHEN json_extract(${body}, '$.metadata.parentToolUseId') IS NOT NULL
      THEN '{"metadata":{"parentToolUseId":1}}'
    WHEN json_type(${body}, '$.metadata.agentMessageIds') = 'array'
      AND json_array_length(${body}, '$.metadata.agentMessageIds') > 0
      THEN json_set(${main}, '$.metadata.agentMessageIds', json_extract(${body}, '$.metadata.agentMessageIds'))
    ELSE ${main} END END`;
};

const triggers = (agents: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const table of ["messages", "closed_messages"] as const) {
      yield* sql.unsafe(`CREATE TRIGGER ${table}_usage_insert AFTER INSERT ON ${table} BEGIN
      UPDATE ${table} SET usage_metadata = ${projection("new", agents)} WHERE rowid = new.rowid;
    END`);
      yield* sql.unsafe(`CREATE TRIGGER ${table}_usage_update AFTER UPDATE OF message, role ON ${table}
      WHEN new.usage_metadata IS NOT (${projection("new", agents)}) BEGIN
        UPDATE ${table} SET usage_metadata = ${projection("new", agents)} WHERE rowid = new.rowid;
      END`);
    }
  });

/**
 * The attribution Usage reads, projected from each message into `usage_metadata` by triggers that
 * cover every writer, close, reopen and fork copies included; Usage never parses transcripts on a
 * request. Only the agent, the model (even an oversized one, so admission refuses rather than
 * truncating a label) and the native ids are kept; unrelated metadata and all parts stay in the
 * message. Updating `usage_metadata` rewrites the whole row, so the update trigger skips a write
 * whose projection hasn't changed: a streaming reply's attribution rarely does. As the 1.0 baseline
 * made it, keeping Claude Code's and Codex's agent only.
 */
export const usageSchema = triggers(AGENTS_KEPT_BY_BASELINE);

/**
 * `0024_usage_every_agent`: the triggers again, keeping every agent's name, and each stored reply
 * of an agent the old ones dropped projected again, so its past turns are attributed too. Only those
 * rows are rewritten; Claude Code's and Codex's projections are already what the new triggers give.
 * Its agents are listed as written, so a later agent needs a migration of its own.
 */
export const usageEveryAgent = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of ["messages", "closed_messages"] as const) {
    yield* sql.unsafe(`DROP TRIGGER IF EXISTS ${table}_usage_insert`);
    yield* sql.unsafe(`DROP TRIGGER IF EXISTS ${table}_usage_update`);
  }
  yield* triggers(AGENTS_KEPT_SINCE_0024);
  const added = AGENTS_KEPT_SINCE_0024.filter(
    (agent) => !(AGENTS_KEPT_BY_BASELINE as ReadonlyArray<string>).includes(agent),
  );
  for (const table of ["messages", "closed_messages"] as const) {
    yield* sql.unsafe(`UPDATE ${table} SET usage_metadata = ${projection(table, AGENTS_KEPT_SINCE_0024)}
      WHERE role = 'assistant' AND json_valid(message)
        AND json_extract(message, '$.metadata.agent') IN (${added.map((agent) => `'${agent}'`).join(", ")})`);
  }
});
