import {
  autonomyOf,
  embeddingOn,
  InvalidState,
  isClaudeFamily,
  isPinned,
  type ModelRef,
  type ModelSlot,
  type OrchestratorCharter,
  type StartTaskInput,
  type TaskModelSelection,
  defaultSlotOf,
  slotAgent,
  fullOnlyOrchestrator,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { moveKindOf } from "../../runtime/agent-switch.ts";
import { discoverDefaultModel } from "../../runtime/default-model.ts";
import { resolveSessionModelHere, slotHereNow } from "../../runtime/model-slots.ts";
import { orchestratorGateRefusal } from "../gate-needs.ts";
import { subscriptionTaskCharter } from "../task-models.ts";
import { sameTaskModel, sameTaskSelection } from "../task-selection.ts";
import {
  admittedForRole,
  gateNeedsReason,
  gateOfAutonomy,
  kindName,
  startModeFor,
  workerModelLabel,
} from "../rules.ts";
import { type OrchestrationKit, underKeysOf, projectKey, startupKeysOf } from "./kit.ts";
import { admitWorkspaceReader, projectWorkspaceOf } from "./reader-workspaces.ts";
import type { OrchestrationShape } from "./shape.ts";

/** Planning and starting a user's task, and the model a thread opens on. */
export const makeTaskStartup = (kit: OrchestrationKit) => {
  const {
    store,
    hosts,
    needsUnderGate,
    autoHere,
    projectsOf,
    findThread,
    taskStartupLock,
    workspaceStartupKeys,
  } = kit;

  const preservedOrchestratorModel = (
    saved: ModelSlot | undefined,
    firstPick: ModelRef,
  ): Effect.Effect<ModelRef> =>
    Effect.gen(function* () {
      if (
        saved === undefined ||
        !isPinned(saved) ||
        saved.agent !== "claude" ||
        saved.profileId !== undefined ||
        !isClaudeFamily(saved.model) ||
        firstPick.agent !== "claude" ||
        firstPick.profileId !== undefined ||
        isClaudeFamily(firstPick.model)
      ) {
        return firstPick;
      }
      const resolved = yield* resolveSessionModelHere(hosts, saved, { exact: true }).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      return resolved !== undefined && resolved.model === firstPick.model
        ? { ...firstPick, model: saved.model }
        : firstPick;
    });

  const openModel = (charter: OrchestratorCharter, expected?: ModelRef, fromProfile = false) =>
    Effect.gen(function* () {
      const settings = yield* store.getSettings;
      const exact = embeddingOn(settings);
      const own = yield* slotHereNow(hosts, charter.orchestratorModel);
      const fallback = defaultSlotOf(settings);
      const app =
        own.model === undefined && !fullOnlyOrchestrator(slotAgent(fallback))
          ? yield* slotHereNow(hosts, fallback)
          : {};
      const preferred = own.model ?? app.model;
      const selected = preferred ?? expected ?? (yield* discoverDefaultModel(hosts));
      const model = yield* resolveSessionModelHere(hosts, selected, { exact });
      const expectedModel =
        expected === undefined
          ? undefined
          : yield* resolveSessionModelHere(hosts, expected, { exact });
      const missing = own.missing ?? (preferred === undefined ? app.missing : undefined);
      const note =
        missing === undefined
          ? undefined
          : `The orchestrator's ${own.missing === undefined ? "default " : ""}model can't run here: ${missing}. It opens on ${workerModelLabel(model)} instead.`;
      if (fullOnlyOrchestrator(model.agent) && own.model === undefined)
        return yield* new InvalidState({
          message: `Select ${kindName(model.agent)} explicitly for a Full autonomy workspace, or choose Claude Code or Codex.`,
        });
      if (!admittedForRole(model.agent, "orchestrator"))
        return yield* new InvalidState({
          message: `${kindName(model.agent)} cannot orchestrate. Choose an admitted harness explicitly in Settings → Workspaces.`,
        });
      if (expectedModel !== undefined && !sameTaskModel(model, expectedModel))
        return yield* new InvalidState({
          message:
            "The task's selected orchestrator changed. Check the task preview and start again.",
        });
      const gate = gateOfAutonomy(autonomyOf(charter));
      const why = yield* orchestratorGateRefusal(
        model,
        gate,
        fromProfile ? Effect.succeed(false) : kit.hookOn,
      );
      if (why !== undefined) return yield* new InvalidState({ message: why });
      const mode = startModeFor(
        model.agent,
        settings,
        {},
        yield* autoHere(model.agent, gate, model.profileId !== undefined),
      );
      const needs = yield* needsUnderGate(model, gate, mode);
      if (needs !== undefined)
        return yield* new InvalidState({
          message: `The selected task orchestrator is ${kindName(model.agent)}'s ${model.model}. ${gateNeedsReason(needs, model.agent, mode)}${needs === "harness" ? "" : " Prepare the native approval home or choose another harness that holds this approval policy."}`,
        });
      return { model, chosen: selected, mode, ...(note === undefined ? {} : { note }) };
    });

  const taskContext = (input: Pick<StartTaskInput, "target" | "autonomy">) =>
    Effect.gen(function* () {
      const settings = yield* store.getSettings;
      const { target } = input;
      const state =
        "workspaceId" in target
          ? yield* store.getWorkspace(target.workspaceId)
          : yield* projectWorkspaceOf(
              yield* store.listWorkspaces,
              target.projectId,
              yield* store.listProjects,
            );
      if (state !== undefined) yield* admitWorkspaceReader(state);
      const projectIds =
        state?.workspace.projectIds ?? ("projectId" in target ? [target.projectId] : []);
      yield* projectsOf(projectIds);
      if (
        state !== undefined &&
        input.autonomy !== undefined &&
        autonomyOf(state.charter) !== input.autonomy
      )
        return yield* new InvalidState({
          message: `${state.workspace.name} already has a workspace, at ${autonomyOf(state.charter)} autonomy, which it keeps. Check the task preview and start again.`,
        });
      const charter = state?.charter ?? subscriptionTaskCharter(settings.agents, input.autonomy);
      const holder =
        state?.workspace.orchestratorThreadId === undefined
          ? undefined
          : yield* findThread(state.workspace.orchestratorThreadId);
      return { settings, state, projectIds, charter, holder };
    });

  const taskContextKey = (context: Effect.Success<ReturnType<typeof taskContext>>) =>
    JSON.stringify({
      agents: context.settings.agents,
      workspace:
        context.state === undefined
          ? undefined
          : {
              id: context.state.workspace.id,
              projectIds: context.state.workspace.projectIds,
              homeProjectId: context.state.workspace.homeProjectId,
              orchestratorThreadId: context.state.workspace.orchestratorThreadId,
            },
      charter: context.charter,
      holder:
        context.holder === undefined
          ? undefined
          : { id: context.holder.id, model: context.holder.model },
    });

  const taskPlan = (input: Pick<StartTaskInput, "target" | "autonomy" | "orchestrator">) =>
    Effect.gen(function* () {
      const context = yield* taskContext(input);
      const { settings, charter, holder } = context;
      const exact = embeddingOn(settings);
      const picked = input.orchestrator;
      if (picked !== undefined && !admittedForRole(picked.agent, "orchestrator"))
        return yield* new InvalidState({
          message: `${kindName(picked.agent)} threads can't be orchestrators yet. Pick another orchestrator model.`,
        });
      const resolvedPick =
        picked === undefined ? undefined : yield* resolveSessionModelHere(hosts, picked, { exact });
      const opened =
        holder === undefined
          ? yield* openModel(
              picked === undefined ? charter : { ...charter, orchestratorModel: picked },
            )
          : undefined;
      const switching = holder?.sessionSwitch?.target;
      const moves =
        holder !== undefined &&
        resolvedPick !== undefined &&
        !sameTaskModel(holder.model, resolvedPick) &&
        (switching === undefined || !sameTaskModel(switching, resolvedPick));
      if (moves) {
        const why = yield* orchestratorGateRefusal(
          resolvedPick,
          gateOfAutonomy(autonomyOf(charter)),
          kit.hookOn,
        );
        if (why !== undefined) return yield* new InvalidState({ message: why });
      }
      const move = moves
        ? yield* moveKindOf(store, hosts, holder, resolvedPick).pipe(
            Effect.mapError(
              (e) =>
                new InvalidState({
                  message: `The orchestrator can't move to ${kindName(resolvedPick.agent)} · ${resolvedPick.model} as this task starts. ${e.message}`,
                }),
            ),
          )
        : undefined;
      const orchestrator =
        holder === undefined
          ? opened!.model
          : resolvedPick !== undefined
            ? resolvedPick
            : holder.model;
      const selection: TaskModelSelection = {
        orchestrator,
        ...(holder === undefined ? {} : { orchestratorThreadId: holder.id }),
        ...(opened?.note === undefined ? {} : { orchestratorNote: opened.note }),
        ...(moves ? { orchestratorFrom: holder.model } : {}),
        ...(move === "fresh" ? { orchestratorFresh: true } : {}),
      };
      const fresh = Effect.gen(function* () {
        const current = yield* taskContext(input);
        if (taskContextKey(current) !== taskContextKey(context))
          return yield* new InvalidState({
            message: "The task's selected harness changed. Check the task preview and start again.",
          });
      });
      return { selection, fresh, state: context.state, resolvedPick };
    });

  const taskPreflight: OrchestrationShape["taskPreflight"] = (input) =>
    Effect.gen(function* () {
      const plan = yield* taskPlan(input);
      yield* plan.fresh;
      return plan.selection;
    });

  const startupKeys = (input: Pick<StartTaskInput, "target">) =>
    Effect.gen(function* () {
      const target = input.target;
      if ("workspaceId" in target) return yield* workspaceStartupKeys(target.workspaceId);
      const state = yield* projectWorkspaceOf(
        yield* store.listWorkspaces,
        target.projectId,
        yield* store.listProjects,
      );
      return state === undefined
        ? [projectKey(target.projectId)]
        : startupKeysOf(state.workspace.id, state);
    });

  const withTaskStartup =
    (
      openForTask: (pick?: ModelRef) => OrchestrationShape["open"],
    ): OrchestrationShape["withTaskStartup"] =>
    (input, selected, run) =>
      Effect.gen(function* () {
        const plan = yield* taskPlan(input);
        return yield* underKeysOf(
          taskStartupLock,
          startupKeys(input),
          Effect.gen(function* () {
            yield* plan.fresh;
            if (selected !== undefined && !sameTaskSelection(plan.selection, selected))
              return yield* new InvalidState({
                message:
                  "The task's selected harness changed. Check the task preview and start again.",
              });
            const { target, autonomy, orchestrator: picked } = input;
            const current = plan.selection;
            const firstPick = current.orchestratorThreadId === undefined ? picked : undefined;
            const open = openForTask(firstPick)(
              "projectId" in target ? { projectId: target.projectId, autonomy } : target,
              current.orchestratorThreadId !== undefined && picked !== undefined
                ? undefined
                : current.orchestrator,
            );
            const result = yield* run(open);
            if (
              firstPick !== undefined &&
              plan.state !== undefined &&
              sameTaskModel(plan.resolvedPick ?? firstPick, current.orchestrator)
            ) {
              const id = plan.state.workspace.id;
              const latest = yield* store.getWorkspace(id);
              const toSave = yield* preservedOrchestratorModel(
                latest.charter.orchestratorModel,
                firstPick,
              );
              const why = yield* orchestratorGateRefusal(
                toSave,
                gateOfAutonomy(autonomyOf(latest.charter)),
                kit.hookOn,
              );
              if (why !== undefined) return result;
              yield* store.updateWorkspace(id, (state) => ({
                ...state,
                charter: { ...state.charter, orchestratorModel: toSave },
              }));
              yield* kit.workspacesChanged;
            }
            return result;
          }),
        );
      });

  return { openModel, taskPreflight, withTaskStartup, startupKeys };
};

/** What `makeTaskStartup` makes, for the parts whose `deps` take some of it. */
export type TaskStartup = ReturnType<typeof makeTaskStartup>;
