import {
  claudeFamilyLabel,
  claudeLabel,
  currentAntigravityModel,
  CUSTOM_MODEL_DESCRIPTION,
  GATEWAY_UNLISTED_WARNING,
  isClaudeFamily,
  listedRow,
  profileAllowsModel,
  resolveSessionModel,
  supersededModels,
  type AgentKind,
  type AgentModel,
  type ModelRef,
  type ProfileId,
  type ReasoningVariant,
  type ThreadProfileBinding,
} from "@gram/contracts";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

import { agentLabel } from "@/agents/agent-label";
import { useApi } from "@/api/context";
import type { ShellListedModel, ShellModels } from "@/embed/contract";
import { useEmbedShell } from "@/embed/store";

import { DEFAULT_MODEL_OPTIONS, EFFORT_OPTIONS } from "./options";
import type { PickerOption } from "./picker";

const ModelsAllowed = createContext<Pick<ThreadProfileBinding, "models"> | undefined>(undefined);

/** Narrows the model lists under it to what `profile` lets a thread run; nothing without a limit. */
export function ModelsAllowedBy({
  profile,
  children,
}: {
  profile: Pick<ThreadProfileBinding, "models"> | undefined;
  children: ReactNode;
}) {
  return createElement(
    ModelsAllowed.Provider,
    { value: profile?.models === undefined ? undefined : profile },
    children,
  );
}

/** `models` as the thread the pickers pick for may run them (`ModelsAllowedBy`). */
export const allowedModels = (
  models: readonly AgentModel[] | undefined,
  agent: AgentKind,
  profile: Pick<ThreadProfileBinding, "models"> | undefined,
): readonly AgentModel[] | undefined =>
  models === undefined || profile?.models === undefined
    ? models
    : models.filter((model) => profileAllowsModel(profile, model.id, modelRuns(agent, model)));

/** The limit `ModelsAllowedBy` sets here, if any. */
export const useModelsAllowed = () => useContext(ModelsAllowed);

/**
 * `models.list` for an agent, through `profileId` for a gateway agent; `undefined` until it resolves
 * or while the server lacks it. Under `ModelsAllowedBy`, only the models its thread may run.
 */
export function useModelsQuery(agent: AgentKind, profileId?: ProfileId, enabled = true) {
  const limit = useModelsAllowed();
  const query = useListedModelsQuery(agent, profileId, enabled);
  const models = query.data?.models;
  const narrowed = useMemo(() => allowedModels(models, agent, limit), [models, agent, limit]);
  return limit === undefined || query.data === undefined || narrowed === models
    ? query
    : { ...query, data: { ...query.data, models: narrowed ?? [] } };
}

function useListedModelsQuery(agent: AgentKind, profileId?: ProfileId, enabled = true) {
  const api = useApi();
  const query = useQuery({
    queryKey: ["models", agent, profileId ?? null],
    queryFn: () =>
      profileId === undefined ? api.listModels(agent) : api.listModels(agent, profileId),
    retry: false,
    retryOnMount: false,
    staleTime: 5 * 60_000,
    enabled,
  });
  const served = useServedModels(agent, profileId);
  return served === undefined || !query.isError
    ? query
    : { ...query, isError: false as const, error: null, data: { models: served } };
}

/**
 * The rows of the models a deployment serves an agent (`ShellModels.listed`): each named as the
 * app names it, else as Claude Code names the alias that runs it ("Sonnet 5.6"), the first the
 * default. Efforts are not listed, so every one is offered, as for a list the agent never gave.
 */
export const servedRows = (
  listed: readonly ShellListedModel[] | undefined,
): readonly AgentModel[] | undefined =>
  listed === undefined || listed.length === 0
    ? undefined
    : listed.map((model, index) => ({
        id: model.id,
        displayName: model.name ?? claudeLabel(model.id) ?? model.id,
        supportsEffort: true,
        ...(index === 0 ? { isDefault: true } : {}),
      }));

/** What the embedding app serves `agent` on its own account; never for a gateway profile. */
export function useServedModels(
  agent: AgentKind,
  profileId?: ProfileId,
): readonly AgentModel[] | undefined {
  const listed = useEmbedShell((s) =>
    profileId === undefined ? s.models.listed?.[agent] : undefined,
  );
  return useMemo(() => servedRows(listed), [listed]);
}

export function useModels(
  agent: AgentKind,
  profileId?: ProfileId,
): readonly AgentModel[] | undefined {
  const query = useModelsQuery(agent, profileId);
  return query.isError ? undefined : query.data?.models;
}

/**
 * `useModels` with the one thing it can't say: whether the question has been answered. `undefined`
 * models mean "still asking" while `settled` is false and "the agent couldn't say" once it is true,
 * which a caller deciding what NOT to show has to tell apart.
 */
export function useModelsSettled(
  agent: AgentKind,
  enabled = true,
  profileId?: ProfileId,
): {
  readonly models: readonly AgentModel[] | undefined;
  readonly settled: boolean;
} {
  const { data, isPending, isError, isFetched } = useModelsQuery(agent, profileId, enabled);
  return { models: isError ? undefined : data?.models, settled: !isPending || isFetched };
}

const NAMED = /^([a-z]+)\s+(\d+)\.(\d+)(?:\s|$)/i;

/**
 * The pinned model id `row` runs, by the model catalogue's rule (`resolveModel`): its
 * `resolvedId`; for a Claude alias row with none, the id its display name says (`Opus 5.6` runs
 * `claude-opus-5-6`, a `[1m]` row its windowed id); a pinned row's own id. `undefined` when the row
 * says nothing of it, such as Claude Code's `default` named without a version.
 */
export const modelRuns = (agent: AgentKind, row: AgentModel): string | undefined => {
  if (row.resolvedId !== undefined) return row.resolvedId;
  if (agent !== "claude") return row.id;
  if (/^claude-/i.test(row.id)) return row.id.toLowerCase();
  const named = NAMED.exec(row.displayName.trim());
  if (named === null) return undefined;
  const id = `claude-${named[1]!.toLowerCase()}-${named[2]}-${named[3]}`;
  if (claudeLabel(id) === undefined || !row.displayName.trim().startsWith(claudeLabel(id)!))
    return undefined;
  return /\[1m\]$/i.test(row.id) ? `${id}[1m]` : id;
};

type OfferCheck = (model: {
  readonly agent: AgentKind;
  readonly id: string;
  readonly runs?: string;
  readonly profile?: string;
}) => boolean;

/**
 * `models` as the embedding app offers them (`ShellModels.offered`): every one on Gram's own, or
 * when the app's check throws. `undefined` stays undefined, so a list still loading still is.
 */
export const offeredModels = (
  models: readonly AgentModel[] | undefined,
  agent: AgentKind,
  offered: OfferCheck | undefined,
  profileId?: ProfileId,
  paidBy?: PaidBy,
): readonly AgentModel[] | undefined => {
  if (models === undefined) return models;
  if (offered === undefined)
    return paidBy === undefined ? models : withPayer(models, agent, paidBy);
  const kept = models.filter((model) => {
    const runs = modelRuns(agent, model);
    try {
      return offered({
        agent,
        id: model.id,
        ...(runs === undefined ? {} : { runs }),
        ...(profileId === undefined ? {} : { profile: profileId }),
      });
    } catch {
      return true;
    }
  });
  return paidBy === undefined ? kept : withPayer(kept, agent, paidBy);
};

type PaidBy = (model: {
  readonly agent: AgentKind;
  readonly id: string;
  readonly runs?: string;
}) => string | undefined;

const withPayer = (
  models: readonly AgentModel[],
  agent: AgentKind,
  paidBy: PaidBy,
): readonly AgentModel[] =>
  models.map((model) => {
    const runs = modelRuns(agent, model);
    let payer: string | undefined;
    try {
      payer = paidBy({ agent, id: model.id, ...(runs === undefined ? {} : { runs }) })?.trim();
    } catch {
      payer = undefined;
    }
    if (payer === undefined || payer === "") return model;
    return {
      ...model,
      description: model.description ? `${model.description} · ${payer}` : payer,
    };
  });

/**
 * The model a draft moves to when the one it has is not offered: the agent's default among those
 * that are, else the first. `undefined` while it may stay: nothing is narrowed, the list is still
 * loading, nothing is offered, or its model is (including a Claude family alias whose family has an
 * offered pinned model).
 */
export const offeredReplacement = (
  listed: readonly AgentModel[] | undefined,
  narrowed: boolean,
  value: string,
): string | undefined => {
  if (!narrowed || listed === undefined || listed.length === 0 || value === "") return undefined;
  if (listed.some((model) => model.id === value || model.resolvedId === value)) return undefined;
  if (isClaudeFamily(value) && resolveSessionModel({ agent: "claude", model: value }, listed).ok) {
    return undefined;
  }
  return (listed.find((model) => model.isDefault === true) ?? listed[0])!.id;
};

/**
 * Resolves a Claude family alias (`opus`, `sonnet`, `haiku`, `fable`) for a fresh start against
 * the models an embedding app supplies (`ShellModels.listed` / `ShellModels.offered`): when the
 * agent lists the alias itself, keeps it; when the deployment supplies pinned ids, resolves to the
 * newest listed and offered pinned id of that family; when the deployment narrows the list and
 * offers none of that family, refuses naming the family.
 */
export const resolveEmbeddedModel = (
  ref: ModelRef,
  models: readonly AgentModel[] | undefined,
  shellModels: Pick<ShellModels, "listed" | "offered">,
):
  | { readonly ok: true; readonly model: ModelRef }
  | { readonly ok: false; readonly message: string } => {
  if (ref.agent !== "claude" || ref.profileId !== undefined || !isClaudeFamily(ref.model)) {
    return { ok: true, model: ref };
  }
  const deploymentSupplies =
    shellModels.listed?.[ref.agent] !== undefined || shellModels.offered !== undefined;
  const source = models ?? servedRows(shellModels.listed?.[ref.agent]);
  const offered = offeredModels(source, ref.agent, shellModels.offered, ref.profileId);
  if (offered === undefined) return { ok: true, model: ref };
  if (!deploymentSupplies && offered.length === 0) return { ok: true, model: ref };
  const resolved = resolveSessionModel(ref, offered);
  if (!resolved.ok) {
    return {
      ok: false,
      message: `No ${claudeFamilyLabel(resolved.family)} (${resolved.family}) model is offered here.`,
    };
  }
  if (deploymentSupplies && resolved.listed?.resolvedId !== undefined) {
    return { ok: true, model: { ...ref, model: resolved.listed.resolvedId } };
  }
  return { ok: true, model: resolved.model };
};

/** `resolveEmbeddedModel` for a draft submission: returns the exact model or throws its refusal. */
export function resolveDraftModel(
  ref: ModelRef,
  models: readonly AgentModel[] | undefined,
): ModelRef;
export function resolveDraftModel(
  ref: ModelRef | undefined,
  models: readonly AgentModel[] | undefined,
): ModelRef | undefined;
export function resolveDraftModel(
  ref: ModelRef | undefined,
  models: readonly AgentModel[] | undefined,
): ModelRef | undefined {
  if (ref === undefined) return undefined;
  const resolved = resolveEmbeddedModel(ref, models, useEmbedShell.getState().models);
  if (!resolved.ok) throw new Error(resolved.message);
  return resolved.model;
}

/**
 * Resolves a New task orchestrator pick once against the browser's listed/offered models so both
 * `taskPreflight` and `startTask` send the exact same model ref.
 */
export function useResolvedOrchestratorPick(pick: ModelRef | undefined): {
  readonly model: ModelRef | undefined;
  readonly error?: string;
} {
  const shellModels = useEmbedShell((s) => s.models);
  const query = useModelsQuery(pick?.agent ?? "claude", pick?.profileId, pick !== undefined);
  const models = query.isError ? undefined : query.data?.models;
  if (pick === undefined) return { model: undefined };
  const resolved = resolveEmbeddedModel(pick, models, shellModels);
  return resolved.ok ? { model: resolved.model } : { model: undefined, error: resolved.message };
}

const matchedRow = (
  models: readonly AgentModel[] | undefined,
  id: string | undefined,
): AgentModel | undefined => {
  if (models === undefined || id === undefined) return undefined;
  const direct = listedRow(models, id);
  if (direct !== undefined) return direct;
  if (isClaudeFamily(id)) {
    const resolved = resolveSessionModel({ agent: "claude", model: id }, models);
    if (resolved.ok) return resolved.listed;
  }
  return undefined;
};

/**
 * The picker's id for a thread's or roster entry's model: the catalogue row it names (an alias,
 * the pinned id an alias row runs, a Claude family alias resolved to the newest pinned row, or its
 * display name), else the id as stored. A thread stored on `claude-fable-5-2` shows, with its
 * check and efforts, as the `fable` row while the agent says `fable` runs that id.
 */
export const pickerModelId = (
  models: readonly AgentModel[] | undefined,
  id: string | undefined,
): string | undefined => (id === undefined ? undefined : (matchedRow(models, id)?.id ?? id));

/**
 * A model's name as the composer's picker shows it: the agent's own display name for the model
 * (`pickerModelId`), else the built-in Claude name, else the id itself ("opus" reads "Opus 5.6"
 * when resolved against a pinned list or "Claude Opus" before discovery, `claude-sonnet-5-6`
 * "Sonnet 5.6").
 */
export const modelDisplayName = (
  models: readonly AgentModel[] | undefined,
  agent: AgentKind,
  id: string,
): string => {
  const current = currentAntigravityModel({ agent, model: id }).model;
  const row = agent === "claude" ? matchedRow(models, current) : listedRow(models, current);
  if (row !== undefined) return row.displayName;
  return (
    (agent === "claude"
      ? (DEFAULT_MODEL_OPTIONS.find((o) => o.value === id)?.label ?? claudeLabel(id))
      : undefined) ?? id
  );
};

/**
 * `modelDisplayName` for every model in `refs`, from the same `models.list` answers the composer's
 * picker reads (one per agent and gateway profile), so a form names a model as the composer does.
 */
export function useModelNames(refs: readonly (ModelRef | undefined)[]): (ref: ModelRef) => string {
  const api = useApi();
  const listed = useEmbedShell((s) => s.models.listed);
  const keys = [
    ...new Map(
      refs.flatMap((ref) =>
        ref === undefined ? [] : [[`${ref.agent}:${ref.profileId ?? ""}`, ref] as const],
      ),
    ).values(),
  ];
  const results = useQueries({
    queries: keys.map((ref) => ({
      queryKey: ["models", ref.agent, ref.profileId ?? null],
      queryFn: () =>
        ref.profileId === undefined
          ? api.listModels(ref.agent)
          : api.listModels(ref.agent, ref.profileId),
      retry: false,
      retryOnMount: false,
      staleTime: 5 * 60_000,
    })),
  });
  return (ref) => {
    const index = keys.findIndex(
      (each) => each.agent === ref.agent && (each.profileId ?? "") === (ref.profileId ?? ""),
    );
    const result = index === -1 ? undefined : results[index];
    const models =
      result?.data?.models ??
      (result?.isError === true && ref.profileId === undefined
        ? servedRows(listed?.[ref.agent])
        : undefined);
    return modelDisplayName(models, ref.agent, ref.model);
  };
}

/**
 * Asks `models.list` again for an agent if what the UI holds is stale, as a picker opens, so a model
 * the account gained or lost since shows without a reload.
 */
export function useRefreshModels(agent: AgentKind, profileId?: ProfileId): () => void {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.refetchQueries({
      queryKey: ["models", agent, profileId ?? null],
      stale: true,
    });
  }, [queryClient, agent, profileId]);
}

/**
 * The model picker's section for what `agent` lists through `profileId`: the agent's name on the
 * user's own subscription, else the gateway profile's.
 */
export function useProviderLabel(agent: AgentKind, profileId: ProfileId | undefined): string {
  const api = useApi();
  const { data: profiles } = useQuery({
    queryKey: ["profiles"],
    queryFn: () => api.listProfiles(),
    enabled: profileId !== undefined,
  });
  if (profileId === undefined) return agentLabel(agent);
  return profiles?.find((profile) => profile.id === profileId)?.name ?? "Gateway";
}

/** What the picker says of a thread's model its gateway doesn't offer (or no longer does). */
export const NOT_LISTED_BY_GATEWAY = GATEWAY_UNLISTED_WARNING;

/**
 * What the picker says of a Claude thread's model the user's own Claude account doesn't list (or no
 * longer does). "May", since an early-access id the account takes is never listed.
 */
export const NOT_LISTED_BY_ACCOUNT = "Not offered by your Claude account; it may not work";
export const NOT_LISTED_BY_CODEX = "Not listed by your Codex account; it may not work";
export const NOT_LISTED_BY_ANTIGRAVITY = "Not listed by Antigravity; it may not work";

const baseId = (id: string) => id.replace(/\[1m\]$/i, "");

/** Whether `id` (or its Claude family alias) is offered by `models`. */
export const isModelOffered = (models: readonly AgentModel[], id: string): boolean =>
  matchedRow(models, id) !== undefined ||
  models.some(
    (m) =>
      m.id === id ||
      (m.resolvedId !== undefined &&
        (baseId(m.id) === baseId(id) || baseId(m.resolvedId) === baseId(id))),
  );

/** The model picker's amber warning for a Claude thread its account doesn't list the model of. */
export const accountModelWarning = (
  models: readonly AgentModel[] | undefined,
  modelId: string | undefined,
): string | undefined =>
  models === undefined || modelId === undefined || isModelOffered(models, modelId)
    ? undefined
    : NOT_LISTED_BY_ACCOUNT;

/** What the picker warns of a model the list lacks: the gateway's word, or the agent's. */
export const unlistedWarning = (
  agent: AgentKind,
  profileId: ProfileId | undefined,
): string | undefined =>
  profileId !== undefined
    ? NOT_LISTED_BY_GATEWAY
    : agent === "claude"
      ? NOT_LISTED_BY_ACCOUNT
      : agent === "codex"
        ? NOT_LISTED_BY_CODEX
        : agent === "antigravity"
          ? NOT_LISTED_BY_ANTIGRAVITY
          : undefined;

/** The section a model the user added in Settings lists under, past the agents' own. */
export const CUSTOM_GROUP = "Custom";

/**
 * Picker options from the server's models, else `fallback` (the built-in Claude list); always
 * includes `current`, described as `unlisted` when the server's models lack it, unless it names
 * one of their rows another way (`pickerModelId`), which then stands for it. A model's warning
 * stands in for its description. With `group` (the agent or gateway the list comes from), each
 * option lists under it, and a model added in Settings under `CUSTOM_GROUP`.
 */
export function modelOptions(
  models: readonly AgentModel[] | undefined,
  current: string | undefined,
  fallback: readonly PickerOption<string>[] = DEFAULT_MODEL_OPTIONS,
  unlisted?: string,
  group?: string,
): PickerOption<string>[] {
  const inGroup = (custom: boolean) =>
    group === undefined ? {} : { group: custom ? CUSTOM_GROUP : group };
  const superseded = models === undefined ? undefined : supersededModels(models);
  const options: PickerOption<string>[] = models
    ? models.map((m) => {
        const description = m.warning ?? m.description;
        return {
          value: m.id,
          label: m.displayName,
          ...(description ? { description } : {}),
          ...inGroup(m.description === CUSTOM_MODEL_DESCRIPTION && m.warning === undefined),
          ...(superseded?.has(m.id) === true && m.id !== current ? { legacy: true } : {}),
        };
      })
    : fallback.map((option) => ({ ...option, ...inGroup(false) }));
  if (current && !options.some((o) => o.value === current) && !matchedRow(models, current)) {
    options.push({
      value: current,
      label: claudeLabel(current) ?? current,
      ...(models && unlisted !== undefined && !isModelOffered(models, current)
        ? { description: unlisted }
        : {}),
      ...inGroup(false),
    });
  }
  return options;
}

/**
 * What to warn about a gateway thread's model, for the model picker's amber tint: that the gateway
 * doesn't offer it, or the agent's own warning. Nothing while the models are still loading.
 */
export const gatewayModelWarning = (
  models: readonly AgentModel[] | undefined,
  modelId: string | undefined,
): string | undefined => {
  if (!models || modelId === undefined) return undefined;
  const model = listedRow(models, modelId);
  return model === undefined ? NOT_LISTED_BY_GATEWAY : model.warning;
};

/** Why an effort for a model its gateway lists none for is offered anyway, for a tooltip. */
export const UNLISTED_EFFORTS =
  "The gateway doesn't list efforts for this model; it may ignore or reject one";

/**
 * The efforts `modelId` supports; every effort while the server hasn't listed models, and the ones
 * the server offers, each labelled as not listed, for a model whose gateway lists none.
 */
export function effortOptions(
  models: readonly AgentModel[] | undefined,
  modelId: string | undefined,
): readonly PickerOption<ReasoningVariant>[] {
  if (!models) return EFFORT_OPTIONS;
  const model = matchedRow(models, modelId);
  if (!model?.supportsEffort) return [];
  const efforts = model.efforts;
  const offered = efforts
    ? EFFORT_OPTIONS.filter((o) => efforts.includes(o.value))
    : EFFORT_OPTIONS;
  return model.effortsUnlisted
    ? offered.map((o) => ({ ...o, label: `${o.label} (not listed)` }))
    : offered;
}

/**
 * The effort a thread keeps on switching to `modelId`: its current one while the new model offers
 * it, else none, so the model's own default applies rather than an effort it may reject.
 */
export const effortAfterSwitch = (
  models: readonly AgentModel[] | undefined,
  modelId: string,
  variant: ReasoningVariant | undefined,
): ReasoningVariant | undefined =>
  variant !== undefined && effortOptions(models, modelId).some((o) => o.value === variant)
    ? variant
    : undefined;

/** Whether the gateway `modelId` runs on lists no efforts for it (see `effortOptions`). */
export const effortsUnlisted = (
  models: readonly AgentModel[] | undefined,
  modelId: string | undefined,
): boolean => matchedRow(models, modelId)?.effortsUnlisted === true;

/** The model `models.list` marks as default, else the first. */
export const defaultModelId = (models: readonly AgentModel[] | undefined): string | undefined =>
  (models?.find((m) => m.isDefault) ?? models?.[0])?.id;

/** Past this many models a Settings model picker searches; the composer's always does. */
export const MODEL_SEARCH_THRESHOLD = 8;

export interface ModelGroup {
  readonly label: string;
  readonly items: readonly PickerOption<string>[];
}

const UNGROUPED = "Models";

/** The searching picker's last section: the models a newer one of their family supersedes. */
export const LEGACY_GROUP = "Legacy models";

/** How many of `options` the picker folds under Legacy models: superseded, and not starred. */
export const legacyCount = (
  options: readonly PickerOption<string>[],
  favourite: (value: string) => boolean,
): number => options.filter((option) => option.legacy === true && !favourite(option.value)).length;

/**
 * The searching picker's sections: favourites first, then the rest by their `group` (the agent or
 * gateway, or Custom), each section where its first model is in the list, in the list's order.
 * Without groups the rest are one section, "Other models" below favourites. A superseded model
 * that isn't a favourite (`legacy`) is left out, or with `legacyShown` listed last under
 * `LEGACY_GROUP`.
 */
export function modelGroups(
  options: readonly PickerOption<string>[],
  favourite: (value: string) => boolean,
  legacyShown = true,
): ModelGroup[] {
  const starred = options.filter((option) => favourite(option.value));
  const unstarred = options.filter((option) => !favourite(option.value));
  const legacy = unstarred.filter((option) => option.legacy === true);
  const rest = unstarred.filter((option) => option.legacy !== true);
  const grouped = options.some((option) => option.group !== undefined);
  const sections = new Map<string, PickerOption<string>[]>();
  for (const option of rest) {
    const label = grouped
      ? (option.group ?? UNGROUPED)
      : starred.length > 0
        ? "Other models"
        : UNGROUPED;
    const section = sections.get(label);
    if (section) section.push(option);
    else sections.set(label, [option]);
  }
  return [
    ...(starred.length > 0 ? [{ label: "Favourites", items: starred }] : []),
    ...[...sections].map(([label, items]) => ({ label, items })),
    ...(legacyShown && legacy.length > 0 ? [{ label: LEGACY_GROUP, items: legacy }] : []),
  ];
}

/**
 * Whether every word of `query` is in the model's name, id, description or group (its agent or
 * gateway), ignoring case.
 */
export function matchesModel(option: PickerOption<string>, query: string): boolean {
  const haystack =
    `${option.label} ${option.value} ${option.description ?? ""} ${option.group ?? ""}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}
