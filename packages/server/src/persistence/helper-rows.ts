import { HelperKind, RequestId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HelperStore } from "../helper/store.ts";
import type { SqlClient } from "../platform/unstable.ts";

const isHelperKind = Schema.is(HelperKind);

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);

/** The helper scheduler's tables. */
export const helperRows = (sql: SqlClient.SqlClient): HelperStore => {
  return {
    addUsage: (d) =>
      run(sql`INSERT INTO helper_usage
            (day, kind, model, calls, input_tokens, output_tokens, cost_usd, failures)
          VALUES (${d.day}, ${d.kind}, ${d.model}, ${d.calls}, ${d.inputTokens}, ${d.outputTokens},
            ${d.costUsd}, ${d.failures})
          ON CONFLICT (day, kind, model) DO UPDATE SET
            calls = calls + excluded.calls,
            input_tokens = input_tokens + excluded.input_tokens,
            output_tokens = output_tokens + excluded.output_tokens,
            cost_usd = cost_usd + excluded.cost_usd,
            failures = failures + excluded.failures`).pipe(Effect.asVoid),
    usageOn: (day) =>
      run(
        sql<{
          kind: string;
          model: string;
          calls: number;
          input_tokens: number;
          output_tokens: number;
          cost_usd: number;
          failures: number;
        }>`SELECT kind, model, calls, input_tokens, output_tokens, cost_usd, failures
            FROM helper_usage WHERE day = ${day} ORDER BY kind, model`,
      ).pipe(
        Effect.map((rows) =>
          rows.flatMap((r) =>
            isHelperKind(r.kind)
              ? [
                  {
                    kind: r.kind,
                    model: r.model,
                    calls: Number(r.calls),
                    inputTokens: Number(r.input_tokens),
                    outputTokens: Number(r.output_tokens),
                    costUsd: Number(r.cost_usd),
                    failures: Number(r.failures),
                  },
                ]
              : [],
          ),
        ),
      ),
    getOutput: (threadId, kind, requestId) =>
      run(
        sql<{
          basis: string;
          prompt_version: number;
          model: string;
          data: string;
          created_at: number;
        }>`SELECT basis, prompt_version, model, data, created_at FROM helper_outputs
            WHERE thread_id = ${threadId} AND kind = ${kind} AND request_id = ${requestId ?? ""}`,
      ).pipe(
        Effect.map(([row]) =>
          row === undefined
            ? undefined
            : {
                threadId,
                kind,
                ...(requestId === undefined ? {} : { requestId: RequestId.make(requestId) }),
                basis: row.basis,
                promptVersion: Number(row.prompt_version),
                model: row.model,
                data: JSON.parse(row.data) as unknown,
                createdAt: Number(row.created_at),
              },
        ),
      ),
    putOutput: (r) =>
      run(sql`INSERT INTO helper_outputs
            (thread_id, kind, request_id, basis, prompt_version, model, data, created_at)
          SELECT ${r.threadId}, ${r.kind}, ${r.requestId ?? r.scope ?? ""}, ${r.basis}, ${r.promptVersion}, ${r.model},
            ${JSON.stringify(r.data)}, ${r.createdAt}
          WHERE EXISTS (SELECT 1 FROM threads WHERE id = ${r.threadId})
          AND (${r.requestId ?? ""} = '' OR EXISTS
            (SELECT 1 FROM pending_requests WHERE thread_id = ${r.threadId} AND id = ${r.requestId ?? ""}))
          ON CONFLICT (thread_id, kind, request_id) DO UPDATE SET
            basis = excluded.basis,
            prompt_version = excluded.prompt_version,
            model = excluded.model,
            data = excluded.data,
            created_at = excluded.created_at`).pipe(Effect.asVoid),
    addEvent: (day, kind, event, n) =>
      run(sql`INSERT INTO helper_events (day, kind, event, n) VALUES (${day}, ${kind}, ${event}, ${n})
          ON CONFLICT (day, kind, event) DO UPDATE SET n = n + excluded.n`).pipe(Effect.asVoid),
    eventsSince: (since, kind) =>
      run(
        sql<{ readonly event: string; readonly n: number }>`SELECT event, SUM(n) AS n
            FROM helper_events WHERE kind = ${kind} AND day >= ${since} GROUP BY event`,
      ).pipe(Effect.map((rows) => Object.fromEntries(rows.map((row) => [row.event, row.n])))),
  };
};
