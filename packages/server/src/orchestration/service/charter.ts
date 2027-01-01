import { publishWithdrawals } from "./withdrawals.ts";
import {
  autonomyOf,
  briefFooterOf,
  routineWhenText,
  InvalidState,
  connectorSetOf,
  type ConnectorSet,
  type OrchestratorCharter,
  type RoutineState,
  type Thread,
  type WorkspaceState,
  applyCharterWrites,
  heavyStepsOf,
  heavyStepsSetOf,
  withRoutineGenerations,
  withRoutineIds,
  settingsHold,
  type SettingsRequirement,
  type WorkspaceId,
  slotAgent,
  profileAllowsModel,
  profileModelRefusal,
  narrowedCharter,
  pastSharedLimits,
  sameValue,
  withSharedDefaults,
} from "@gram/contracts";
import * as Cause from "effect/Cause";
import { byNobodyKnown, changeHolds } from "../../persistence/words-sources.ts";
import { FOOTER, routineText, type TextKey, textsOf } from "../../persistence/workspace-texts.ts";
import * as Effect from "effect/Effect";
import type { SettingsAuditEntry } from "../../persistence/thread-store.ts";
import { holdsNoGate, orchestratorGateRefusal } from "../gate-needs.ts";
import {
  admittedForRole,
  gateNeedsReason,
  gateOfAutonomy,
  kindName,
  rosterText,
} from "../rules.ts";
import {
  workersOf,
  CHARTER_MOVED,
  ROUTE_AT_LIMIT_LINE,
  OTHER_WORKER_MODELS_LINE,
  WATCH_DEFAULT_BRANCH_LINE,
  footerLine,
  refuseConnectorEntries,
  type OrchestrationKit,
  underKeysOf,
} from "./kit.ts";
import type { OrchestrationShape } from "./shape.ts";
import { tellNotes, type ToldNote } from "./tell-notes.ts";
import type { Digests } from "./digests.ts";
import { randomUUID } from "node:crypto";
import type { OutboxState } from "../outbox.ts";
import { sharedLines } from "./charter-lines.ts";
import { subscriptionTaskCharter } from "../task-models.ts";
import { packingLine } from "../worker-packing.ts";

const routinesKey = (charter: Pick<OrchestratorCharter, "routines">): string =>
  JSON.stringify(charter.routines ?? []);

/**
 * The outbox without the run states of routines `charter` no longer has; the same outbox when
 * nothing goes. An unsettled run of one is let go with it: its worker carries on as the
 * orchestrator's. A routine turned off keeps its state, its claim included, so a run still going
 * is followed to its end; the routines engine clears its next run (`routines/routines.ts`).
 */
export const pruneRoutineRuns = (
  outbox: OutboxState,
  charter: Pick<OrchestratorCharter, "routines">,
): OutboxState => {
  const runs = outbox.routineRuns;
  if (runs === undefined) return outbox;
  const keys = new Set(
    (charter.routines ?? []).flatMap((routine) =>
      routine.id === undefined ? [] : [routine.id as string],
    ),
  );
  if (Object.keys(runs).every((key) => keys.has(key))) return outbox;
  const kept = Object.entries(runs).filter(([key]) => keys.has(key));
  const { routineRuns: _, ...rest } = outbox;
  return kept.length === 0 ? rest : { ...rest, routineRuns: Object.fromEntries(kept) };
};

/**
 * The outbox with one routine's run state changed by `change` (undefined: forgotten), and that
 * state: the same outbox when `change` leaves it as it was.
 */
export const withRoutineRun = (
  outbox: OutboxState,
  id: string,
  change: (before: RoutineState | undefined) => RoutineState | undefined,
): readonly [OutboxState, RoutineState | undefined] => {
  const before = outbox.routineRuns?.[id];
  const after = change(before);
  if (after === before) return [outbox, after];
  const { [id]: _gone, ...others } = outbox.routineRuns ?? {};
  const runs = after === undefined ? others : { ...others, [id]: after };
  const { routineRuns: _runs, ...rest } = outbox;
  return [Object.keys(runs).length === 0 ? rest : { ...rest, routineRuns: runs }, after];
};

const withIdsOf =
  (compute: (standing: OrchestratorCharter) => OrchestratorCharter | undefined) =>
  (standing: OrchestratorCharter) => {
    const next = compute(standing);
    return next === undefined ? undefined : withIds(standing, next);
  };

const withIds = (prior: OrchestratorCharter, charter: OrchestratorCharter): OrchestratorCharter => {
  const routines = withRoutineGenerations(
    prior.routines,
    withRoutineIds(prior.routines, charter.routines, randomUUID),
  );
  return routines === charter.routines || routines === undefined
    ? charter
    : { ...charter, routines };
};

const charterChangeNotes = (
  before: Pick<
    OrchestratorCharter,
    | "workerBriefFooter"
    | "routeAtLimit"
    | "otherWorkerModels"
    | "watchDefaultBranch"
    | "mergeDefault"
    | "routines"
    | "workerPacking"
    | "workersPerMachine"
    | "heavySteps"
  >,
  after: OrchestratorCharter,
  who: string,
): ReadonlyArray<ToldNote> => {
  const notes: Array<ToldNote> = [];
  const say = (tells: ReadonlyArray<TextKey>, text: string) => void notes.push({ text, tells });
  const footer = briefFooterOf(after);
  if (briefFooterOf(before) !== footer) {
    say(
      [FOOTER],
      footer === undefined
        ? `${who} removed the worker brief footer: Gram appends nothing to briefs now, so put what a worker needs in its brief.`
        : `${who} changed your charter's ${footerLine(footer)}`,
    );
  }
  if ((before.routeAtLimit === true) !== (after.routeAtLimit === true)) {
    say(
      [],
      after.routeAtLimit === true
        ? `${who} turned on your charter's ${ROUTE_AT_LIMIT_LINE}.`
        : `${who} turned off offering another worker model at a limit: spawns stop at limits as before, with no alternatives.`,
    );
  }
  if (packingLine(before) !== packingLine(after)) {
    say(
      [],
      `${who} changed your charter's line on where workers run: ${packingLine(after)}. Workers already running stay where they are.`,
    );
  }
  const setByOrchestrator = heavyStepsSetOf(after)?.by === "orchestrator";
  if (heavyStepsOf(before) !== heavyStepsOf(after) && !setByOrchestrator) {
    say(
      [],
      heavyStepsOf(after) === "grow"
        ? `${who} set heavy steps on shared machines to grow: when more workers ask for room than a machine runs, it is asked for the next size up.`
        : `${who} set heavy steps on shared machines to take turns: when more workers ask for room than a machine runs, the rest wait and are told when it is their turn.`,
    );
  }
  if ((before.otherWorkerModels === true) !== (after.otherWorkerModels === true)) {
    say(
      [],
      after.otherWorkerModels === true
        ? `${who} turned on your charter's ${OTHER_WORKER_MODELS_LINE}.`
        : `${who} turned off other worker models: spawn workers only on the charter's worker models now.`,
    );
  }
  if ((before.mergeDefault === "whenReady") !== (after.mergeDefault === "whenReady"))
    say(
      [],
      after.mergeDefault === "whenReady"
        ? "At full autonomy, Gram can now queue new main pull requests opened in the Create PR dialog for workers. Use spawn_worker holdMerge for work that must wait for your release."
        : `${who} turned off automatic merging for worker pull requests. Gram removed automatically queued pull requests. Manual merges stay queued. Earlier pull requests need manual arming even if the setting is turned back on.`,
    );
  if ((before.watchDefaultBranch === true) !== (after.watchDefaultBranch === true)) {
    say(
      [],
      after.watchDefaultBranch === true
        ? `${who} turned on your charter's ${WATCH_DEFAULT_BRANCH_LINE}.`
        : `${who} turned off watching the default branch after merges: you are no longer told when it turns red.`,
    );
  }
  if (routinesKey(before) !== routinesKey(after)) {
    const on = (after.routines ?? []).filter((routine) => routine.off !== true);
    say(
      on.flatMap(({ id }) => (id === undefined ? [] : [routineText(id)])),
      on.length === 0
        ? "The workspace's routines changed: none runs now."
        : `The workspace's routines changed. Now: ${on.map((routine) => `"${routine.name}" ${routineWhenText(routine)}`).join("; ")}.`,
    );
  }
  return notes;
};

/**
 * A charter a proposal's card set `heavySteps` on, without the orchestrator's record of setting it:
 * the user's word is the last, and the row and the charter note say so.
 */
export const withoutStaleHeavyStepsSet = (
  charter: OrchestratorCharter | undefined,
  writes: ReadonlyArray<{ readonly key: string }>,
): OrchestratorCharter | undefined => {
  if (charter === undefined || !writes.some((write) => write.key === "workspace.heavySteps"))
    return charter;
  const { heavyStepsSet: _set, ...rest } = charter;
  return rest;
};

/** What the charter takes from the rest of the service. */
export interface CharterDeps {
  readonly wake: Digests["wake"];
  /** Says a workspace's routines changed, so the routines engine looks again. */
  readonly routinesChanged: (workspaceId: WorkspaceId) => Effect.Effect<void>;
}

/** Writing and changing a workspace's charter. */
export const makeCharter = (kit: OrchestrationKit, deps: CharterDeps) => {
  const {
    store,
    findThread,
    taskStartupLock,
    workspaceStartupKeys,
    needsUnderGate,
    workspacesChanged,
    orchestrationChanged,
    rosterFor,
    updateOutbox,
    reload,
    runtimes,
  } = kit;
  const { wake } = deps;

  const checkCharter = (
    standing: WorkspaceState | undefined,
    charter: OrchestratorCharter,
    fromProfile = false,
  ) =>
    Effect.gen(function* () {
      const switchHolderNow = standing?.workspace.orchestratorThreadId;
      if (
        switchHolderNow !== undefined &&
        (yield* findThread(switchHolderNow))?.sessionSwitch !== undefined
      )
        return yield* new InvalidState({
          message: "Wait for the orchestrator switch before editing this workspace's charter.",
        });
      const outside = (charter.routines ?? []).find(
        (routine) =>
          routine.project !== undefined &&
          standing !== undefined &&
          !standing.workspace.projectIds.includes(routine.project),
      );
      if (outside !== undefined) {
        return yield* new InvalidState({
          message: `The routine "${outside.name}" names a project that isn't one of this workspace's.`,
        });
      }
      const orchestratorAgent = slotAgent(charter.orchestratorModel);
      if (orchestratorAgent !== undefined && !admittedForRole(orchestratorAgent, "orchestrator")) {
        return yield* new InvalidState({
          message: `${kindName(orchestratorAgent)} threads can't be orchestrators yet.`,
        });
      }
      const slot = charter.orchestratorModel;
      if (
        slot !== undefined &&
        "model" in slot &&
        switchHolderNow !== undefined &&
        JSON.stringify(slot) !== JSON.stringify(standing?.charter.orchestratorModel)
      ) {
        const profile = (yield* findThread(switchHolderNow))?.profile;
        if (profile !== undefined && !profileAllowsModel(profile, slot.model))
          return yield* new InvalidState({ message: profileModelRefusal(profile, slot.model) });
      }
      yield* refuseConnectorEntries(charter);
      const past =
        standing?.shared === undefined ? undefined : pastSharedLimits(charter, standing.shared);
      if (past !== undefined) return yield* new InvalidState({ message: past });
      const gate = gateOfAutonomy(autonomyOf(charter));
      if (
        standing !== undefined &&
        gateOfAutonomy(autonomyOf(standing.charter)) === undefined &&
        gate !== undefined
      ) {
        const pending = (yield* kit.readOutbox(standing.workspace.id)).handoff?.freshOn;
        if (pending !== undefined && holdsNoGate(pending.agent))
          return yield* new InvalidState({
            message: `Wait for the ${kindName(pending.agent)} handoff, then switch the orchestrator to Claude Code, Codex, OpenCode or Antigravity before lowering autonomy.`,
          });
        const holder = standing.workspace.orchestratorThreadId;
        const threads = yield* store.listThreads;
        const held = [
          ...threads.filter((thread) => thread.id === holder),
          ...workersOf(threads, standing).filter(
            (worker) => !worker.parked && worker.completedReason === undefined,
          ),
        ];
        const inTheWay: Array<{
          readonly thread: Thread;
          readonly why: string;
          readonly mode: boolean;
        }> = [];
        for (const thread of held) {
          const needs = yield* needsUnderGate(thread.model, gate, thread.mode, thread);
          if (needs !== undefined) {
            inTheWay.push({
              thread,
              why: gateNeedsReason(needs, thread.model.agent, thread.mode),
              mode: needs === "mode",
            });
          }
        }
        if (inTheWay.length > 0) {
          const names = inTheWay.map(({ thread }) => `“${thread.title}”`).join(", ");
          const whys = [...new Set(inTheWay.map(({ why }) => why))].join(" ");
          const changeMode = inTheWay.some(({ mode }) => mode)
            ? " Choose a mode that can ask."
            : "";
          const remedy = inTheWay.some(
            ({ thread }) => thread.role === "orchestrator" && holdsNoGate(thread.model.agent),
          )
            ? "Switch the orchestrator to Claude Code, Codex, OpenCode or Antigravity before lowering autonomy." +
              (inTheWay.some(({ thread }) => thread.spawnedBy !== undefined)
                ? " Switch the affected workers, detach them or let them finish."
                : "")
            : "You can also detach them or let them finish, then lower autonomy.";
          return yield* new InvalidState({
            message: `Autonomy can't go from full to ${autonomyOf(charter)} yet, because ${names} can't enforce its approval policy. ${whys}${changeMode} ${remedy}`,
          });
        }
      }
      if (orchestratorAgent !== undefined) {
        const profileGated = fromProfile || standing?.workspace.fromProfile === true;
        const why = yield* orchestratorGateRefusal(
          { agent: orchestratorAgent },
          gate,
          profileGated ? Effect.succeed(false) : kit.hookOn,
        );
        if (why !== undefined) return yield* new InvalidState({ message: why });
      }
    });

  const afterCharter = (
    workspaceId: WorkspaceId,
    state: WorkspaceState,
    prior: OrchestratorCharter,
    who = "The user",
  ) =>
    Effect.gen(function* () {
      const whose = `${who.charAt(0).toLowerCase()}${who.slice(1)}`;
      const before = autonomyOf(prior);
      const rosterBefore = prior.workerModels;
      const connectorsBefore: ConnectorSet | undefined = connectorSetOf(prior);
      const charter = state.charter;
      const holder = state.workspace.orchestratorThreadId;
      if (
        holder !== undefined &&
        JSON.stringify(rosterBefore ?? []) !== JSON.stringify(charter.workerModels ?? [])
      ) {
        const thread = yield* findThread(holder);
        if (thread !== undefined) {
          const here = yield* rosterFor(thread, charter);
          const note = rosterText(
            `${who} changed your worker models. From now on, pick from these (agent:model, then what ${whose} wants it used for):`,
            here.roster,
            here.unavailable,
            here.catalogue,
          );
          const tells = [...textsOf(state).keys()].filter((key) => key.startsWith("model:"));
          yield* tellNotes(kit, workspaceId, [{ text: note, tells }]);
          yield* wake(workspaceId, `${whose} changed the worker models`, true);
        }
      }
      if (routinesKey(prior) !== routinesKey(charter)) {
        yield* updateOutbox(workspaceId, (outbox) => [
          pruneRoutineRuns(outbox, charter),
          undefined,
        ]);
        yield* deps.routinesChanged(workspaceId);
      }
      const changed = charterChangeNotes(prior, charter, who);
      if (holder !== undefined && changed.length > 0) {
        yield* tellNotes(kit, workspaceId, changed);
        yield* wake(workspaceId, `${whose} changed how workers are briefed or routed`, true);
      }
      const connectorsChanged =
        JSON.stringify(connectorsBefore) !== JSON.stringify(connectorSetOf(charter));
      if (before !== autonomyOf(charter)) {
        yield* Effect.logInfo("orchestration autonomy changed").pipe(
          Effect.annotateLogs({ workspaceId, from: before, to: autonomyOf(charter) }),
        );
      }
      if (before !== autonomyOf(charter) || connectorsChanged) {
        const threads = yield* store.listThreads;
        const held = [
          ...threads.filter((thread) => thread.id === holder),
          ...workersOf(threads, state).filter((worker) => !worker.parked),
        ];
        const codex = connectorsChanged
          ? held.filter((thread) => thread.model.agent === "codex").map((thread) => thread.id)
          : [];
        const anyCodex =
          connectorsChanged &&
          [...threads.filter((thread) => thread.id === holder), ...workersOf(threads, state)].some(
            (thread) => thread.model.agent === "codex",
          );
        for (const thread of held) if (!codex.includes(thread.id)) yield* reload(thread.id);
        if (gateOfAutonomy(autonomyOf(charter)) !== undefined) {
          const parked = workersOf(threads, state).filter((worker) => worker.parked === true);
          for (const thread of [...held, ...parked]) {
            if (!holdsNoGate(thread.model.agent)) continue;
            if (thread.parked === true) yield* reload(thread.id);
            yield* runtimes
              .interrupt(thread.id)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("a turn without the outward gate couldn't be interrupted").pipe(
                    Effect.annotateLogs({ threadId: thread.id, cause: Cause.pretty(cause) }),
                  ),
                ),
              );
          }
        }
        if (anyCodex) {
          yield* runtimes.mcpConfigChanged({ agent: "codex", threads: codex, always: true });
        }
      }
    });

  const writeCharter = (
    workspaceId: WorkspaceId,
    compute: (standing: OrchestratorCharter) => OrchestratorCharter | undefined,
    audit?: SettingsAuditEntry,
    requires: ReadonlyArray<SettingsRequirement> = [],
  ) =>
    Effect.gen(function* () {
      const switchHolder = (yield* store.getWorkspace(workspaceId)).workspace.orchestratorThreadId;
      if (
        switchHolder !== undefined &&
        (yield* findThread(switchHolder))?.sessionSwitch !== undefined
      )
        return yield* new InvalidState({
          message: "Wait for the orchestrator switch before editing this workspace's charter.",
        });

      const holds = yield* changeHolds;
      yield* store.noteWorkspaceAct(workspaceId, holds);
      const computeWithIds = withIdsOf(compute);
      const { state, auditSeq, prior } = yield* underKeysOf(
        taskStartupLock,
        workspaceStartupKeys(workspaceId),
        Effect.gen(function* () {
          const standing = yield* store.getWorkspace(workspaceId);
          const charter = computeWithIds(standing.charter);
          if (charter === undefined) return yield* new InvalidState({ message: CHARTER_MOVED });
          yield* checkCharter(standing, charter);
          let priorCharter: OrchestratorCharter = standing.charter;
          let committedState: WorkspaceState;
          let committedAudit: number | undefined;
          if (audit === undefined) {
            committedState = yield* store.updateWorkspace(workspaceId, (current) => {
              priorCharter = current.charter;
              return { ...current, charter };
            });
          } else {
            const done = yield* store.updateWorkspaceAudited(
              workspaceId,
              (current) => {
                const next = computeWithIds(current.charter);
                if (next === undefined) return undefined;
                priorCharter = current.charter;
                return { ...current, charter: next };
              },
              audit,
              (settings) => settingsHold(settings, requires),
            );
            if (done === undefined) return yield* new InvalidState({ message: CHARTER_MOVED });
            committedState = done.state;
            committedAudit = done.auditSeq;
          }
          return { state: committedState, auditSeq: committedAudit, prior: priorCharter };
        }),
      ).pipe(publishWithdrawals(kit));
      yield* workspacesChanged;
      yield* orchestrationChanged(workspaceId);
      yield* afterCharter(workspaceId, state, prior);
      yield* store.noteWorkspaceAct(workspaceId, holds);
      return { state, auditSeq };
    }).pipe(Effect.uninterruptible);

  const setCharter: OrchestrationShape["setCharter"] = (workspaceId, charter) =>
    writeCharter(workspaceId, () => charter).pipe(Effect.map(({ state }) => state));

  const changeCharter: OrchestrationShape["changeCharter"] = (
    workspaceId,
    writes,
    audit,
    requires = [],
  ) =>
    writeCharter(
      workspaceId,
      (standing) => withoutStaleHeavyStepsSet(applyCharterWrites(standing, writes), writes),
      audit,
      requires,
    ).pipe(Effect.map(({ state, auditSeq }) => ({ state, auditSeq: auditSeq! })));

  const editCharter = (
    workspaceId: WorkspaceId,
    compute: (standing: OrchestratorCharter) => OrchestratorCharter | undefined,
  ) => writeCharter(workspaceId, compute).pipe(Effect.map(({ state }) => state));

  const setShared: OrchestrationShape["setShared"] = (workspaceId, { owner, shared }) =>
    Effect.gen(function* () {
      const settings = yield* store.getSettings;
      const done = yield* underKeysOf(
        taskStartupLock,
        workspaceStartupKeys(workspaceId),
        Effect.gen(function* () {
          const before = yield* store.getWorkspace(workspaceId);
          const held = before.shared;
          if (shared !== null && held?.id === shared.id && shared.version < held.version)
            return { before, after: before, narrowed: [] };
          const defaulted =
            shared === null
              ? before.charter
              : withSharedDefaults(
                  before.charter,
                  held?.defaults,
                  shared.defaults,
                  subscriptionTaskCharter(settings.agents),
                );
          const { charter, narrowed } =
            shared === null
              ? { charter: defaulted, narrowed: [] }
              : narrowedCharter(defaulted, shared.limits, settings.agents);
          const { shared: _held, ...rest } = before;
          const next: WorkspaceState = {
            ...rest,
            owner,
            charter,
            ...(shared === null ? {} : { shared }),
          };
          if (sameValue(next, before)) return { before, after: before, narrowed };
          const after = yield* store.updateWorkspace(workspaceId, (current) => {
            const { shared: _was, ...kept } = current;
            return { ...kept, owner, charter, ...(shared === null ? {} : { shared }) };
          });
          return { before, after, narrowed };
        }),
      ).pipe(byNobodyKnown, publishWithdrawals(kit));
      const { before, after, narrowed } = done;
      if (after !== before) {
        yield* workspacesChanged;
        yield* orchestrationChanged(workspaceId);
        yield* tellShared(after, before);
        yield* afterCharter(
          workspaceId,
          after,
          before.charter,
          `The shared project “${(after.shared ?? before.shared)?.name}”`,
        );
      }
      return { applied: after.shared?.version, narrowed };
    }).pipe(Effect.uninterruptible);

  const tellShared = ({ workspace, shared }: WorkspaceState, before: WorkspaceState) => {
    const was = before.shared;
    const lines = sharedLines(shared);
    if (workspace.orchestratorThreadId === undefined || sameValue(lines, sharedLines(was)))
      return Effect.void;
    const text =
      shared === undefined
        ? `This workspace is no longer part of the shared project “${was?.name}”: its limits and its standing instructions are gone.`
        : `Your charter now says: ${lines.join(". ")}.`;
    return tellNotes(kit, workspace.id, [{ text, tells: [] }]);
  };

  return { setShared, setCharter, changeCharter, checkCharter, afterCharter, editCharter };
};

/** What `makeCharter` makes, for the parts whose `deps` take some of it. */
export type Charter = ReturnType<typeof makeCharter>;
