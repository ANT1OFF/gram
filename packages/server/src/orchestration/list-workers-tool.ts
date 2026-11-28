import { WorkerState } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineAppTool } from "../app-tools/definition.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { readWorkerReports } from "./report-reads.ts";
import type { OrchestrationShape } from "./service/shape.ts";
import { compactSharedRow } from "./worker-packing.ts";

/** `list_workers`: the orchestrator's ledger, or one worker's reports whole. */
export const listWorkersTool = (deps: {
  readonly orchestration: OrchestrationShape;
  readonly store: ThreadStoreShape;
}) =>
  defineAppTool({
    descriptor: {
      name: "list_workers",
      class: "read",
      description:
        "The ledger of your workers, grouped by feature with each feature's stage and group, and the groups with theirs; how many workers are live beside the charter's cap; the subscription limits in use and the share at which new workers pause; the workspace's `autonomy`; `app`, the running Gram's version and build; and `workerModels`, the models spawn_worker takes, each with what the user wants it for (`useFor`) and the `default`. A full window on credits is no reason to avoid that agent's models. Each worker's row gives its state, machine, branch, pull requests, the start of its last report and its pending requests with their requestId; what is empty is left out. `detail` gives full rows: the whole last report with its interface, the activity line, context use and how many messages you sent it. `live` keeps the workers that count against the cap, `state` those in the states named. Archived groups, their stage notes and archived workers are left out unless includeArchived (or `state` names `archived`); `since` (epoch ms) also leaves out archived, merged and delivered ones last active before it. `reports: {threadId, limit}` gives instead its last reports whole. Reading a row: read_playbook coordinate-workers-and-wakes. Link a thread for the user as [title](#threadId).",
    },
    audience: ["orchestrator"],
    input: Schema.Struct({
      includeArchived: Schema.optionalKey(Schema.Boolean),
      since: Schema.optionalKey(Schema.Number),
      state: Schema.optionalKey(Schema.Array(WorkerState)),
      live: Schema.optionalKey(Schema.Boolean),
      detail: Schema.optionalKey(Schema.Boolean),
      reports: Schema.optionalKey(
        Schema.Struct({ threadId: Schema.String, limit: Schema.optionalKey(Schema.Int) }),
      ),
    }),
    handle: (caller, { state, detail, reports, ...options }) =>
      reports !== undefined
        ? readWorkerReports(deps, caller, reports)
        : deps.orchestration
            .listWorkers(caller, {
              ...options,
              ...(state === undefined ? {} : { states: state }),
            })
            .pipe(
              Effect.map((ledger) => {
                const { costUsdToday: _, ...budget } = ledger.budget;
                return detail === true
                  ? { ...ledger, budget }
                  : {
                      ...ledger,
                      budget,
                      features: ledger.features.map((feature) => ({
                        ...feature,
                        workers: feature.workers.map(compactSharedRow),
                      })),
                    };
              }),
            ),
  });
