import type { WorkspaceState } from "@gram/contracts";
import { SINK_DESCRIPTION_MAX_BYTES } from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import type { OrchestrationShape } from "../orchestration/service.ts";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import type { RoutinesShape } from "../routines/routines.ts";

interface DescribedFrom {
  readonly store: Pick<ThreadStoreShape, "listProjects">;
  readonly orchestration: Pick<OrchestrationShape, "ledger">;
  readonly routines: Pick<RoutinesShape, "list">;
}

/**
 * How a workspace works, for someone outside: its owner and shared project, its
 * settings, routines, features, held briefs and what is ready to start next.
 */
export const describeWorkspace =
  ({ store, orchestration, routines }: DescribedFrom) =>
  (state: WorkspaceState) =>
    Effect.gen(function* () {
      const { workspace, charter } = state;
      const { routines: _routines, heavyStepsSet: _set, ...settings } = charter;
      const ledger = yield* orchestration.ledger(workspace.id);
      const projects = yield* store.listProjects;
      return {
        id: workspace.id,
        name: workspace.name,
        projects: workspace.projectIds.map((id) => ({
          id,
          name: projects.find((project) => project.id === id)?.name ?? id,
          home: id === workspace.homeProjectId,
        })),
        ...(workspace.orchestratorThreadId === undefined
          ? {}
          : { orchestratorThreadId: workspace.orchestratorThreadId }),
        ...(workspace.environment === undefined ? {} : { environment: workspace.environment }),
        paused: state.paused !== undefined,
        ...(state.owner === undefined ? {} : { owner: state.owner }),
        ...(state.shared === undefined ? {} : { shared: state.shared }),
        settings,
        routines: yield* routines.list(workspace.id),
        features: ledger.features.map(({ feature }) => ({
          feature,
          ...(state.stages?.[feature] === undefined ? {} : { stage: state.stages[feature] }),
          paused: state.pausedFeatures?.includes(feature) === true,
        })),
        heldBriefs: ledger.held ?? [],
        ...(state.next === undefined ? {} : { next: state.next }),
      };
    });

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? "");

const LISTS = ["heldBriefs", "features", "routines", "projects"] as const;

/** What was cut from a description: how many of each list, and which settings. */
export type LeftOut = Partial<Record<(typeof LISTS)[number], number>> & {
  readonly settings?: ReadonlyArray<string>;
};

type Described = Readonly<Record<(typeof LISTS)[number], ReadonlyArray<unknown>>> & {
  readonly settings: Readonly<Record<string, unknown>>;
};

/**
 * `description` in at most `max` bytes of JSON: its lists are cut from their ends, the held briefs
 * first, and then its largest settings, with what was cut in `leftOut`.
 */
export const fittedDescription = <A extends Described>(
  description: A,
  max: number = SINK_DESCRIPTION_MAX_BYTES,
): { readonly description: Record<string, unknown>; readonly leftOut?: LeftOut } => {
  let over = bytesOf(description) - max;
  if (over <= 0) return { description };
  const fitted: Record<string, unknown> = { ...description };
  const cut: Partial<Record<(typeof LISTS)[number], number>> = {};
  for (const list of LISTS) {
    const kept = [...description[list]];
    while (over > 0 && kept.length > 0) over -= bytesOf(kept.pop()) + 1;
    if (kept.length === description[list].length) continue;
    fitted[list] = kept;
    cut[list] = description[list].length - kept.length;
  }
  const settings = new Map(Object.entries(description.settings));
  const largest = [...settings].toSorted(([, a], [, b]) => bytesOf(b) - bytesOf(a));
  const named: Array<string> = [];
  for (const [name, value] of largest) {
    if (over <= 0) break;
    settings.delete(name);
    named.push(name);
    over -= bytesOf(name) + bytesOf(value) + 2;
  }
  if (named.length > 0) fitted["settings"] = Object.fromEntries(settings);
  return {
    description: fitted,
    leftOut: { ...cut, ...(named.length === 0 ? {} : { settings: named }) },
  };
};
