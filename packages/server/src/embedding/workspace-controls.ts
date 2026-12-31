import {
  InvalidState,
  type NotFound,
  OrchestratorCharter,
  RoutineId,
  routineNameKey,
  sameValue,
  type ThreadId,
  WorkspaceRoutine,
  type WorkspaceState,
} from "@gram/contracts";
import { noteActed, noteChanged } from "../rpc/acted-words.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { mayReachThread, NOT_YOUR_MACHINE, ownersOf, RoutedFor } from "../host/ownership.ts";
import { mayChangeWorkspace, NOT_YOUR_WORKSPACE } from "../host/workspace-owner.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import type { Actor } from "../http/fronted-identity.ts";
import { Orchestration } from "../orchestration/service.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { Routines } from "../routines/routines.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { answer, EmbedInbound, refusal, type EmbedAnswer } from "./inbound.ts";
import { ActingPerson } from "./person.ts";
import { ONLY_READS, privacyOfWorkspace, readerMay, readerMayWorkspace } from "./readable-by.ts";
import { makeStartParts, remotesOf } from "./start-parts.ts";
import { personOf } from "./thread-messages.ts";
import { describeWorkspace } from "./workspace-description.ts";

const Text = Schema.NonEmptyString.check(Schema.isMaxLength(200));
const Changes = Schema.Record(Schema.String, Schema.Unknown);

/** What a person may change in a workspace from outside, by `action`. */
export const WorkspaceControl = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("settings.change"),
    changes: Changes,
    was: Schema.optionalKey(Changes),
  }),
  Schema.Struct({
    action: Schema.Literal("workspace.change"),
    name: Schema.optionalKey(Text),
    addRepositories: Schema.optionalKey(Schema.Array(Schema.String)),
    removeProjects: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({ action: Schema.Literal("routine.save"), routine: Changes }),
  Schema.Struct({ action: Schema.Literal("routine.remove"), routine: Text }),
  Schema.Struct({ action: Schema.Literal("routine.run"), routine: Text }),
  Schema.Struct({
    action: Schema.Literal("pause"),
    paused: Schema.Boolean,
    feature: Schema.optionalKey(Text),
  }),
  Schema.Struct({
    action: Schema.Literal("feature.stage"),
    feature: Text,
    stage: Text,
    note: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  }),
  Schema.Struct({
    action: Schema.Literal("feature.group"),
    feature: Text,
    group: Schema.optionalKey(Text),
  }),
  Schema.Struct({ action: Schema.Literal("feature.rename"), feature: Text, to: Text }),
  Schema.Struct({ action: Schema.Literal("feature.archive"), feature: Text }),
  Schema.Struct({ action: Schema.Literal("brief.release"), id: Text }),
]);
export type WorkspaceControl = typeof WorkspaceControl.Type;

const NOT_SETTINGS = new Set(["routines", "heavyStepsSet"]);

const invalid = (message: string) => new InvalidState({ message });

const merged = <A>(
  schema: Schema.Codec<A, unknown>,
  standing: object,
  changes: Readonly<Record<string, unknown>>,
): Effect.Effect<A, InvalidState> => {
  const next: Record<string, unknown> = { ...standing, ...changes };
  for (const [key, value] of Object.entries(changes)) if (value === null) delete next[key];
  return Schema.decodeUnknownEffect(schema)(next, { onExcessProperty: "error" }).pipe(
    Effect.mapError((error) => invalid(String(error.message).slice(0, 1000))),
  );
};

export const changedCharter = (
  standing: OrchestratorCharter,
  changes: Readonly<Record<string, unknown>>,
): Effect.Effect<OrchestratorCharter, InvalidState> => {
  const kept = Object.keys(changes).find((key) => NOT_SETTINGS.has(key));
  return kept === undefined
    ? merged(OrchestratorCharter, standing, {
        ...changes,
        ...("heavySteps" in changes ? { heavyStepsSet: null } : {}),
      })
    : Effect.fail(invalid(`\`${kept}\` isn't changed as a setting.`));
};

const named = (routines: ReadonlyArray<WorkspaceRoutine>, name: string) =>
  routines.find(
    (routine) => routine.id === name || routineNameKey(routine.name) === routineNameKey(name),
  );

/** The charter with one routine added, or changed where `id` or else `name` finds it. */
export const withSavedRoutine = (
  standing: OrchestratorCharter,
  { id, ...given }: Readonly<Record<string, unknown>>,
): Effect.Effect<OrchestratorCharter, InvalidState> =>
  Effect.gen(function* () {
    if ("generation" in given) return yield* invalid("`generation` isn't yours to set.");
    const routines = standing.routines ?? [];
    const before =
      typeof id === "string"
        ? routines.find((routine) => routine.id === id)
        : typeof given["name"] === "string"
          ? named(routines, given["name"])
          : undefined;
    if (id !== undefined && before === undefined)
      return yield* invalid("There is no such routine in this workspace.");
    const other = given["on"] != null ? "schedule" : given["schedule"] != null ? "on" : undefined;
    const saved = yield* merged(WorkspaceRoutine, before ?? {}, {
      ...(other === undefined || other in given ? {} : { [other]: null }),
      ...given,
      ...(given["off"] === false ? { off: null } : {}),
    });
    return yield* merged(OrchestratorCharter, standing, {
      routines:
        before === undefined
          ? [...routines, saved]
          : routines.map((routine) => (routine === before ? saved : routine)),
    });
  });

const failed = (error: { readonly _tag: string; readonly message?: string }): EmbedAnswer =>
  error._tag === "NotFound"
    ? refusal(404, "there is no such workspace, feature or routine")
    : refusal(409, error.message ?? "the workspace can't take that now");

/** Serves a workspace's settings, routines and features to a person signed in outside. */
export const WorkspaceControlsInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;
    const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
    const routines = Option.getOrUndefined(yield* Effect.serviceOption(Routines));
    const machines = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts))?.machines;
    if (orchestration === undefined || routines === undefined) return;
    const ownerOf = ownersOf(machines);
    const { projectsOf } = yield* makeStartParts;

    const visibleTo = (person: Actor) =>
      Effect.map(orchestration.listWorkspaces, (states) =>
        states.filter(({ workspace }) =>
          readerMay(
            { subject: person.id },
            privacyOfWorkspace(workspace.id, workspace.orchestratorThreadId),
          ),
        ),
      );

    const describe = describeWorkspace({ store, orchestration, routines });

    const changedWorkspace = (
      { workspace }: WorkspaceState,
      control: Extract<WorkspaceControl, { readonly action: "workspace.change" }>,
    ) =>
      Effect.gen(function* () {
        const home = workspace.homeProjectId;
        const gone = new Set(control.removeProjects);
        if (gone.has(home)) return yield* invalid("The home repository can't be removed.");
        for (const id of gone)
          if (!workspace.projectIds.some((each) => each === id))
            return yield* invalid("There is no such repository in this workspace.");
        const remotes =
          control.addRepositories === undefined || control.addRepositories.length === 0
            ? undefined
            : remotesOf(control.addRepositories);
        if (typeof remotes === "string") return yield* invalid(remotes);
        const added =
          remotes === undefined
            ? []
            : yield* projectsOf(remotes).pipe(Effect.mapError(({ message }) => invalid(message)));
        const kept = workspace.projectIds.filter((id) => id !== home && !gone.has(id));
        return yield* orchestration.saveWorkspace({
          id: workspace.id,
          name: control.name ?? workspace.name,
          projectIds: [home, ...kept, ...added.map(({ id }) => id)],
          homeProjectId: home,
          expected: { name: workspace.name, projectIds: workspace.projectIds },
        });
      });

    const changeOne = (state: WorkspaceState, control: WorkspaceControl) => {
      const id = state.workspace.id;
      const charter = (
        change: (standing: OrchestratorCharter) => Effect.Effect<OrchestratorCharter, InvalidState>,
      ) =>
        Effect.gen(function* () {
          const next = yield* change(state.charter);
          const seen = JSON.stringify(state.charter);
          return yield* orchestration.editCharter(id, (standing) =>
            JSON.stringify(standing) === seen ? next : undefined,
          );
        });
      const routineOf = (name: string) => {
        const found = named(state.charter.routines ?? [], name);
        return found?.id === undefined
          ? Effect.fail(invalid("There is no such routine in this workspace."))
          : Effect.succeed({ ...found, id: RoutineId.make(found.id) });
      };
      switch (control.action) {
        case "settings.change":
          return charter((standing) =>
            Object.entries(control.was ?? {}).every(([key, value]) =>
              sameValue({ ...standing, routines: undefined }[key] ?? null, value),
            )
              ? changedCharter(standing, control.changes)
              : Effect.fail(invalid("This changed meanwhile. Look at it again and try once more.")),
          );
        case "workspace.change":
          return changedWorkspace(state, control);
        case "routine.save":
          return charter((standing) => withSavedRoutine(standing, control.routine));
        case "routine.remove":
          return Effect.flatMap(routineOf(control.routine), (gone) =>
            charter((standing) =>
              Effect.succeed({
                ...standing,
                routines: (standing.routines ?? []).filter((routine) => routine.id !== gone.id),
              }),
            ),
          );
        case "routine.run":
          return Effect.flatMap(routineOf(control.routine), (routine) =>
            routines.runNow(id, routine.id),
          );
        case "pause":
          return control.feature === undefined
            ? orchestration.setPaused(id, control.paused)
            : orchestration.setFeaturePaused(id, control.feature, control.paused);
        case "feature.stage": {
          const { action: _action, ...input } = control;
          return orchestration.setStage(id, input);
        }
        case "feature.group": {
          const { action: _action, ...input } = control;
          return orchestration.setGroup(id, input);
        }
        case "feature.rename":
          return orchestration.renameFeature(id, control.feature, control.to);
        case "feature.archive":
          return orchestration.archiveFeature(id, control.feature);
        case "brief.release":
          return orchestration.releaseHeldBrief(id, control.id);
      }
    };

    yield* inbound.route("POST", "workspace-controls", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const asked = body?.["workspaceId"];
        if (asked !== undefined && typeof asked !== "string")
          return refusal(
            400,
            "`workspaceId` is the id of a workspace or of its orchestrator's thread",
          );
        const visible = yield* visibleTo(person);
        const chosen =
          asked === undefined
            ? visible
            : visible.filter(({ workspace }) =>
                [workspace.id, workspace.orchestratorThreadId].some((id) => id === asked),
              );
        const control = body?.["control"];
        if (control === undefined)
          return answer({ workspaces: yield* Effect.forEach(chosen, describe) });
        const decoded = Schema.decodeUnknownOption(WorkspaceControl)(control);
        if (Option.isNone(decoded)) return refusal(400, "`control` isn't one a workspace takes");
        const [state, another] = chosen;
        if (state === undefined) return refusal(404, "there is no such workspace");
        if (another !== undefined)
          return refusal(400, "name the `workspaceId`: there is more than one");
        if (!readerMayWorkspace({ subject: person.id }, state.workspace, "act"))
          return refusal(409, ONLY_READS);
        const holder: ThreadId | undefined = state.workspace.orchestratorThreadId;
        if (holder !== undefined && !(yield* mayReachThread(store.getThread, ownerOf, holder)))
          return refusal(409, NOT_YOUR_MACHINE);
        if (!(yield* mayChangeWorkspace(state))) return refusal(409, NOT_YOUR_WORKSPACE);
        yield* noteActed(store, person.id, { workspaceId: state.workspace.id });
        const change: Effect.Effect<unknown, InvalidState | NotFound> = changeOne(
          state,
          decoded.value,
        );
        yield* change.pipe(
          Effect.ensuring(noteChanged(store, person.id, { workspaceId: state.workspace.id })),
        );
        yield* store.appendActorEvents(
          actorEventsOf(
            person,
            `workspace.${decoded.value.action}`,
            { workspaceId: state.workspace.id },
            Date.now(),
          ),
        );
        const now = (yield* visibleTo(person)).find((s) => s.workspace.id === state.workspace.id);
        return answer({ workspaces: now === undefined ? [] : [yield* describe(now)] });
      }).pipe(
        Effect.provideService(ActingPerson, idOf(body)),
        Effect.provideService(RoutedFor, { person: idOf(body) }),
        Effect.catch((error) => Effect.succeed(failed(error))),
      ),
    );
  }),
);

const idOf = (body: Readonly<Record<string, unknown>> | undefined): string => {
  const person = body?.["person"];
  return Predicate.isObject(person) && typeof person["id"] === "string" ? person["id"] : "";
};
