import type { OutwardGate } from "@gram/agents";
import { gateHoldsInMode as codexGateHoldsInMode } from "@gram/agents/codex";
import {
  type AgentKind,
  type AgentModel,
  autonomyOf,
  type CatalogueRow,
  customModelsOf,
  effectiveCheckout,
  hostCandidates,
  type HostId,
  hostListing,
  hostOf,
  listedRow,
  LOCAL_HOST_ID,
  type ModelRef,
  type OrchestratorCharter,
  type PermissionMode,
  resolveModel,
  type RosterModel,
  rosterModelHere,
  type Thread,
  withCustomModels,
  type WorkerModel,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import { forMachine } from "../../host/headless.ts";
import type { ListedMachine } from "../../host/remote-hosts.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import type { AgentHosts } from "../../runtime/agent-hosts.ts";
import { AGENT_NAMES } from "../../runtime/agent-names.ts";
import { selectableModels } from "../../runtime/model-efforts.ts";
import { availableHere } from "../../runtime/model-slots.ts";
import { holdsNoGate, needsFullLine } from "../gate-needs.ts";
import {
  ADMITTED,
  gateNeeds,
  gateOfAutonomy,
  kindName,
  type RosterCatalogue,
  type RosterUnavailable,
  startModeFor,
  workerModelUnavailable,
} from "../rules.ts";

const CATALOGUE_WAIT = "3 seconds";

export const placedModelsOf = (machine: ListedMachine | undefined, agent: AgentKind) =>
  agent === "claude" ? machine?.models : agent === "copilot" ? undefined : machine?.[agent]?.models;

/** The adapter's word on whether `kind`'s outward gate holds in `mode`; Claude's hook, OpenCode's rules and Antigravity's own requests ask in every mode. */
export const gateHoldsIn = (kind: AgentKind, mode: PermissionMode): boolean =>
  kind === "codex"
    ? codexGateHoldsInMode(mode)
    : kind === "claude" || kind === "opencode" || kind === "antigravity";

/**
 * A model off the roster `named` resolves to (`otherWorkerModels`): the model to run, at Standard
 * speed and high effort or below, or why the one it names can't run here. `undefined` when no
 * harness here lists it.
 */
export type OtherWorkerModel = { readonly model: ModelRef } | { readonly why: string } | undefined;

const atHigh = (efforts: ReadonlyArray<string> | undefined) => {
  const variant = (["high", "medium", "low"] as const).find((each) => efforts?.includes(each));
  return variant === undefined ? {} : { variant };
};

/** The orchestrator a roster is read for: whether a profile started it, and where it works. */
export type RosterHolder = Pick<Thread, "profile" | "checkout" | "currentCheckout">;

/** The charter's roster as it runs here (`rosterHere`), which `workerModel` picks from. */
export interface WorkerModelsHere {
  /** In the charter's order. */
  readonly roster: ReadonlyArray<RosterModel>;
  readonly unavailable: RosterUnavailable;
  /** Its agents' model catalogues, which name a model by alias, pinned id or display name. */
  readonly catalogue?: RosterCatalogue | undefined;
  /** Resolves a model off the roster, for a charter with `otherWorkerModels` on. */
  readonly other?:
    | ((named: string, profileId?: string | undefined) => Effect.Effect<OtherWorkerModel>)
    | undefined;
}

export interface RosterDeps {
  readonly store: ThreadStoreShape;
  readonly hosts: AgentHosts["Service"];
  readonly hookOn: Effect.Effect<boolean>;
  readonly joinedMachines: () => ReadonlyArray<ListedMachine>;
  readonly nativeGateReady: (kind: AgentKind) => Effect.Effect<boolean>;
  readonly autoHere: (
    kind: AgentKind,
    gate: OutwardGate | undefined,
    gateway?: boolean,
  ) => Effect.Effect<boolean>;
}

/**
 * Reads a charter's roster as it runs on `hostId`, or on this machine. An orchestrator started from
 * a profile (`holder`) has its workers on its own machine, where its profile, not the decision hook,
 * says what is gated.
 */
export const makeRoster = Effect.fnUntraced(function* (deps: RosterDeps) {
  const { store, hosts, hookOn, joinedMachines, nativeGateReady, autoHere } = deps;
  const catalogueListings = yield* FiberSet.make();
  const rosterOn = (
    allowed: ReadonlyArray<WorkerModel>,
    charter: OrchestratorCharter,
    hostId: HostId | undefined,
    profiled: boolean,
  ) =>
    Effect.gen(function* () {
      const profiles = yield* store.listProfiles;
      const settings = yield* store.getSettings;
      const own = new Map<AgentKind, ReadonlyArray<string> | undefined>();
      const catalogue = new Map<AgentKind, ReadonlyArray<CatalogueRow>>();
      const listings = new Map<AgentKind, ReadonlyArray<AgentModel>>();
      const catalogueOf = (agent: AgentKind) =>
        Effect.gen(function* () {
          if (own.has(agent)) return own.get(agent);
          const listing = (yield* hosts.get(agent)).listModels().pipe(Effect.option);
          const found =
            agent === "codex"
              ? yield* listing
              : yield* Fiber.join(yield* FiberSet.run(catalogueListings, listing)).pipe(
                  Effect.timeout(CATALOGUE_WAIT),
                  Effect.orElseSucceed(() => Option.none()),
                );
          const listed = Option.isNone(found)
            ? undefined
            : withCustomModels(found.value, customModelsOf(settings, agent));
          if (listed !== undefined) {
            catalogue.set(agent, listed);
            listings.set(agent, listed);
          }
          const ids = listed?.map((each) => each.id);
          own.set(agent, ids);
          return ids;
        }).pipe(Effect.orElseSucceed(() => undefined));
      const unavailableHere = (model: Pick<ModelRef, "agent" | "model" | "profileId">) =>
        Effect.gen(function* () {
          if (model.profileId === undefined) yield* catalogueOf(model.agent);
          const context = {
            profiles,
            ownModels: own.get(model.agent),
            customModels: customModelsOf(settings, model.agent).map((each) => each.id),
            gated: gateOfAutonomy(autonomyOf(charter)) !== undefined,
            gateReady: yield* nativeGateReady(model.agent),
          };
          const mode = startModeFor(
            model.agent,
            settings,
            charter,
            yield* autoHere(
              model.agent,
              gateOfAutonomy(autonomyOf(charter)),
              model.profileId !== undefined,
            ),
          );
          const unavailable = workerModelUnavailable({ model, ...context });
          if (unavailable !== undefined) return unavailable;
          if (!profiled && holdsNoGate(model.agent) && (yield* hookOn))
            return needsFullLine(model.agent, true);
          const needs = gateNeeds({
            model,
            gate: gateOfAutonomy(autonomyOf(charter)),
            mode,
            hasGatewayProfile: true,
            gateHoldsInMode: gateHoldsIn(model.agent, mode),
          });
          if (needs === "harness") return needsFullLine(model.agent, false);
          return needs === "mode"
            ? `workers start in ${mode} mode here, in which a ${kindName(model.agent)} worker can't ask before a push; pick another worker mode in Settings → Workspaces, or set the workspace's pushes and merges to Allow`
            : undefined;
        });
      const roster: Array<RosterModel> = [];
      const unavailable = new Map<number, string>();
      const following = allowed.some((entry) => "tier" in entry);
      const placedMachine =
        hostId === undefined ? undefined : joinedMachines().find((m) => m.id === hostId);
      const placed = placedMachine?.models;
      const placedCodex = placedMachine?.codex?.models;
      const placedOpenCode = placedMachine?.opencode?.models;
      const available = !following
        ? {}
        : placed !== undefined
          ? {
              claude: hostCandidates(placed),
              ...(placedCodex === undefined ? {} : { codex: placedCodex }),
              ...(placedOpenCode === undefined ? {} : { opencode: placedOpenCode }),
            }
          : yield* availableHere(hosts);
      const machineName = placedMachine?.name;
      for (const [index, stored] of allowed.entries()) {
        const { entry, missing } = rosterModelHere(stored, available);
        if (missing !== undefined) {
          roster.push(entry);
          unavailable.set(index, missing);
          continue;
        }
        const machineList = placedModelsOf(placedMachine, entry.agent);
        if (
          machineList !== undefined &&
          !("tier" in stored) &&
          entry.profileId === undefined &&
          hostListing(machineList, entry.model) === undefined
        ) {
          const cli = AGENT_NAMES[entry.agent];
          roster.push(entry);
          unavailable.set(
            index,
            `${machineName ?? "that machine"}'s ${cli} doesn't list ${entry.model}; pick another model, or update ${cli} there`,
          );
          continue;
        }
        roster.push(entry);
        const why = yield* unavailableHere(entry);
        if (why !== undefined) unavailable.set(index, why);
      }
      const other = (named: string, profileId?: string): Effect.Effect<OtherWorkerModel> =>
        Effect.gen(function* () {
          const wanted = named.trim();
          const prefixed = /^([a-z]+):(.+)$/i.exec(wanted);
          const scoped = ADMITTED.worker.find((agent) => agent === prefixed?.[1]?.toLowerCase());
          const asked = scoped === undefined ? wanted : prefixed![2]!.trim();
          const found: Array<ModelRef> = [];
          for (const agent of scoped === undefined ? ADMITTED.worker : [scoped]) {
            if (profileId === undefined) {
              yield* catalogueOf(agent);
              const listed = resolveModel(listings.get(agent), asked);
              if (listed.ok) {
                found.push({
                  agent,
                  model: listed.row.id,
                  speed: "standard",
                });
              }
            }
            const used = new Set(
              roster.flatMap((entry) =>
                entry.agent === agent && entry.profileId !== undefined ? [entry.profileId] : [],
              ),
            );
            for (const profile of profiles) {
              if (!used.has(profile.id) || (profileId !== undefined && profile.id !== profileId))
                continue;
              const row = profile.models.find((each) => each.id === asked);
              if (row === undefined) continue;
              found.push({
                agent,
                model: row.id,
                profileId: profile.id,
                speed: "standard",
              });
            }
          }
          if (found.length === 0) return undefined;
          const agents = new Set(found.map((each) => each.agent));
          if (agents.size > 1) {
            return {
              why: `more than one harness lists it, so name it as agent:model (${[...agents].map((agent) => `${agent}:${asked}`).join(" or ")})`,
            };
          }
          let first: string | undefined;
          for (const model of found) {
            const why = yield* unavailableHere(model);
            if (why === undefined) {
              const efforts = yield* selectableModels(
                store,
                hosts,
                model.agent,
                model.profileId,
              ).pipe(
                Effect.map((models) => listedRow(models, model.model)?.efforts ?? []),
                Effect.orElseSucceed((): ReadonlyArray<string> => []),
              );
              return { model: { ...model, ...atHigh(efforts) } };
            }
            first ??= why;
          }
          return { why: first! };
        });
      return {
        roster,
        unavailable: unavailable,
        catalogue: catalogue,
        other,
      };
    });

  return (
    allowed: ReadonlyArray<WorkerModel>,
    charter: OrchestratorCharter,
    hostId?: HostId,
    holder?: RosterHolder,
  ) => {
    const profiled = holder?.profile !== undefined;
    const on = hostId ?? (profiled ? hostOf(effectiveCheckout(holder)) : undefined);
    return rosterOn(allowed, charter, on === LOCAL_HOST_ID ? undefined : on, profiled).pipe(
      forMachine(on),
    );
  };
});
