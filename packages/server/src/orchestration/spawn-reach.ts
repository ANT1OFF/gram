import * as Schema from "effect/Schema";

/** What `spawn_worker` takes of what a worker will touch, and the issue it is for. */
export const SPAWN_REACH = {
  scope: Schema.optionalKey(Schema.Array(Schema.String)),
  paths: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString.check(Schema.isMaxLength(500))).check(
      Schema.isMaxLength(100),
    ),
  ),
  issue: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(300))),
};

/** `scope` and `paths` as the one list overlap advice reads. */
export const scopeOf = (
  scope: ReadonlyArray<string> = [],
  paths: ReadonlyArray<string> = [],
): { readonly scope?: ReadonlyArray<string> } => {
  const all = [...new Set([...scope, ...paths])];
  return all.length === 0 ? {} : { scope: all };
};

const DECIDED_BRIEF_MAX = 2_000;

/** What the host is told of a spawn it decides on (`DecisionHook`). */
export const spawnDecision = (input: {
  readonly title: string;
  readonly project: string;
  readonly feature: string;
  readonly brief: string;
  readonly alsoIn?: ReadonlyArray<string>;
  readonly model?: string;
  readonly machine?: string;
  readonly branch?: string;
  readonly browser?: boolean;
  readonly scope?: ReadonlyArray<string>;
  readonly issue?: string;
}) => ({
  action: "spawn" as const,
  detail: {
    title: input.title,
    project: input.project,
    feature: input.feature,
    ...(input.alsoIn === undefined ? {} : { alsoIn: input.alsoIn }),
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.machine === undefined ? {} : { machine: input.machine }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    ...(input.browser === true ? { browser: true } : {}),
    brief: input.brief.slice(0, DECIDED_BRIEF_MAX),
    ...(input.scope === undefined ? {} : { paths: input.scope }),
    ...(input.issue === undefined ? {} : { issue: input.issue }),
  },
});
