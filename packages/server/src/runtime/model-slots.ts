import {
  AgentUnavailable,
  claudeFamilyLabel,
  embeddingOn,
  fastSelectionProblem,
  isClaudeCatalogue,
  isClaudeFamily,
  isTierRef,
  LOCAL_HOST_ID,
  resolveSessionModel,
  sessionHostOf,
  slotHere,
  type AgentModel,
  type AvailableModels,
  type HostId,
  type ModelRef,
  type ModelSlot,
  type SessionModelRefusalReason,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { RemoteHosts, type RemoteHostsShape } from "../host/remote-hosts.ts";
import type { AgentHosts } from "./agent-hosts.ts";
import type { ThreadStore } from "../persistence/thread-store.ts";

/**
 * What this machine's harnesses list on their own logins, for resolving a following slot. A
 * harness that can't list (not installed, signed out) counts as having none. Never a gateway's.
 */
export const availableHere = (hosts: AgentHosts["Service"]): Effect.Effect<AvailableModels> =>
  Effect.gen(function* () {
    const [claude, codex] = yield* Effect.forEach(
      ["claude", "codex"] as const,
      (agent) =>
        hosts.get(agent).pipe(
          Effect.flatMap((host) => host.listModels()),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: 2 },
    );
    return { claude, codex };
  });

const familyResolutionError = (
  model: ModelRef,
  reason: SessionModelRefusalReason,
  family: string,
  where = "here",
): AgentUnavailable => {
  const name = `${claudeFamilyLabel(family)} (${model.model})`;
  const message =
    reason === "unavailable"
      ? `Claude Code's model list couldn't be read ${where} to resolve ${name}. Try again once it is ready, or pick an exact model id.`
      : reason === "empty"
        ? `Claude Code's model list ${where} is empty, so ${name} can't be resolved to an exact model yet. Try again once models load, or pick an exact model id.`
        : reason === "unresolved"
          ? `Claude Code ${where} lists ${model.model} without an exact model id. Try again or pick an exact model id.`
          : `Claude Code doesn't offer any ${name} model ${where}; pick a model it lists.`;
  return new AgentUnavailable({ agent: "claude", reason: "startup-failed", message });
};

const resolveFromList = (
  model: ModelRef,
  listed: ReadonlyArray<AgentModel>,
  exact: boolean,
  where = "here",
): Effect.Effect<ModelRef, AgentUnavailable> => {
  if (listed.length === 0) {
    return exact
      ? Effect.fail(familyResolutionError(model, "empty", model.model, where))
      : Effect.succeed(model);
  }
  if (!isClaudeCatalogue(listed)) return Effect.succeed(model);
  const resolved = resolveSessionModel(model, listed, { exact });
  if (!resolved.ok) {
    return Effect.fail(familyResolutionError(model, resolved.reason, resolved.family, where));
  }
  return Effect.succeed(resolved.model);
};

/**
 * Resolves a Claude family alias (`opus`, `sonnet`, `haiku`, `fable`, and `[1m]` variants) to the
 * model a fresh session runs against what `hosts` lists. When `exact` is true (embedded and hosted
 * sessions), the agent always gets an exact pinned id (`resolvedId` or newest pinned id) and an
 * empty, unreadable, missing, or unresolved list fails with a retryable `AgentUnavailable`.
 * Otherwise (a personal machine), an alias row or unreadable list passes the family name through.
 */
export const resolveSessionModelHere = (
  hosts: AgentHosts["Service"],
  model: ModelRef,
  options?: { readonly exact?: boolean },
): Effect.Effect<ModelRef, AgentUnavailable> =>
  Effect.gen(function* () {
    if (model.agent !== "claude" || model.profileId !== undefined || !isClaudeFamily(model.model)) {
      return model;
    }
    const exact = options?.exact === true;
    const listed = yield* hosts.get("claude").pipe(
      Effect.flatMap((host) => host.listModels()),
      Effect.option,
    );
    if (Option.isNone(listed)) {
      return exact ? yield* familyResolutionError(model, "unavailable", model.model) : model;
    }
    return yield* resolveFromList(model, listed.value, exact);
  });

const effectiveModelHost = (
  thread: Pick<Thread, "checkout" | "currentCheckout" | "dreamHost">,
  placedHostId?: HostId | undefined,
): HostId => {
  const current = sessionHostOf(thread);
  return current !== LOCAL_HOST_ID ? current : (placedHostId ?? current);
};

/**
 * Resolves a Claude family alias against the machine `hostId` the thread runs on — never against
 * this machine's list for another machine. When another machine's model list isn't known yet:
 * fails with a retryable `AgentUnavailable` when `exact` is true (hosted/embedded), or leaves the
 * family name alone on a personal machine.
 */
export const resolveSessionModelForHost = (
  hosts: AgentHosts["Service"],
  remoteHosts: Pick<RemoteHostsShape, "list"> | undefined,
  hostId: HostId,
  model: ModelRef,
  options?: { readonly exact?: boolean },
): Effect.Effect<ModelRef, AgentUnavailable> => {
  if (model.agent !== "claude" || model.profileId !== undefined || !isClaudeFamily(model.model)) {
    return Effect.succeed(model);
  }
  if (hostId === LOCAL_HOST_ID) return resolveSessionModelHere(hosts, model, options);
  const exact = options?.exact === true;
  const machine = remoteHosts?.list().find((m) => m.id === hostId);
  if (machine?.models === undefined) {
    return exact
      ? Effect.fail(
          familyResolutionError(
            model,
            "unavailable",
            model.model,
            machine === undefined ? "on that machine" : `on ${machine.name}`,
          ),
        )
      : Effect.succeed(model);
  }
  return resolveFromList(model, machine.models, exact, `on ${machine.name}`);
};

/**
 * Pins a thread's Claude family alias to the exact model id on the machine it runs on before a
 * session opens. On hosted/embedded servers (`hosting.enabled`), also resolves a family alias
 * saved on a resumed thread, while the thread's machine is online. While it is offline, a session
 * that has been used opens on the name it already ran on: opening it is what starts the machine.
 */
export const pinFreshSessionModel = (
  hosts: AgentHosts["Service"],
  remoteHosts: Pick<RemoteHostsShape, "list"> | undefined,
  store: Pick<ThreadStore["Service"], "getSettings" | "updateThread">,
  publishUpsert: (thread: Thread) => Effect.Effect<void>,
  thread: Thread,
  resumeAt?: string | undefined,
  hostId?: HostId | undefined,
): Effect.Effect<Thread, AgentUnavailable> =>
  Effect.gen(function* () {
    const exact = embeddingOn(yield* store.getSettings);
    const resumed = thread.agentSessionId !== undefined || resumeAt !== undefined;
    if (!exact && resumed) return thread;
    const host = effectiveModelHost(thread, hostId);
    if (resumed && thread.agentSessionUnused !== true && host !== LOCAL_HOST_ID) {
      const machine = remoteHosts?.list().find((each) => each.id === host);
      if (machine?.onlineSince === undefined) return thread;
    }
    const pinned = yield* resolveSessionModelForHost(hosts, remoteHosts, host, thread.model, {
      exact,
    });
    if (pinned.model === thread.model.model) return thread;
    const updated = yield* store
      .updateThread(thread.id, (current) =>
        exact || current.agentSessionId === undefined ? { ...current, model: pinned } : current,
      )
      .pipe(Effect.orElseSucceed(() => ({ ...thread, model: pinned })));
    yield* publishUpsert(updated);
    return updated;
  });

/**
 * Resolves a Claude family alias for `setModel` against the machine `thread` runs on when
 * hosted/embedded (`hosting.enabled`), refusing if it cannot be resolved to an exact id.
 */
export const resolveThreadModelSwitch = (
  hosts: AgentHosts["Service"],
  remoteHosts: Pick<RemoteHostsShape, "list"> | undefined,
  store: Pick<ThreadStore["Service"], "getSettings">,
  thread: Thread,
  model: ModelRef,
  placedHostId?: HostId | undefined,
): Effect.Effect<ModelRef, AgentUnavailable> =>
  Effect.gen(function* () {
    if (!embeddingOn(yield* store.getSettings)) return model;
    return yield* resolveSessionModelForHost(
      hosts,
      remoteHosts,
      effectiveModelHost(thread, placedHostId),
      model,
      { exact: true },
    );
  });

/** Rejects `speed: "fast"` when the host's model listing says `model` does not support it. */
export const checkFastSelection = (
  hosts: AgentHosts["Service"],
  model: ModelRef,
): Effect.Effect<void, AgentUnavailable> =>
  model.speed !== "fast"
    ? Effect.void
    : Effect.gen(function* () {
        const host = yield* hosts.get(model.agent);
        const problem = fastSelectionProblem(
          model,
          yield* host.listModels(
            model.profileId === undefined ? {} : { profileId: model.profileId },
          ),
        );
        if (problem !== undefined) {
          return yield* new AgentUnavailable({ agent: model.agent, message: problem });
        }
      });

export type FreshModelPinner = (
  thread: Thread,
  resumeAt?: string,
  hostId?: HostId,
) => Effect.Effect<Thread, AgentUnavailable>;

/** Captures `RemoteHosts` once at runtime build time for `pinFreshSessionModel`. */
export const makeFreshModelPinner = ({
  hosts,
  store,
  publishUpsert,
}: {
  readonly hosts: AgentHosts["Service"];
  readonly store: Pick<ThreadStore["Service"], "getSettings" | "updateThread">;
  readonly publishUpsert: (thread: Thread) => Effect.Effect<void>;
}): Effect.Effect<FreshModelPinner> =>
  Effect.map(Effect.serviceOption(RemoteHosts), (remote) => {
    const remoteHosts = Option.getOrUndefined(remote);
    return (thread, resumeAt, hostId) =>
      pinFreshSessionModel(hosts, remoteHosts, store, publishUpsert, thread, resumeAt, hostId);
  });

/**
 * A slot as it stands here and now (`slotHere`): a pinned one as saved, a following one resolved
 * through the recommendation against what this machine lists, listing only then. One that can't
 * run here comes back with why, for the caller to say beside whatever stands in.
 */
export const slotHereNow = (
  hosts: AgentHosts["Service"],
  slot: ModelSlot | undefined,
): Effect.Effect<{ readonly model?: ModelRef; readonly missing?: string }> =>
  slot === undefined || !isTierRef(slot)
    ? Effect.succeed(slotHere(slot, {}))
    : availableHere(hosts).pipe(Effect.map((available) => slotHere(slot, available)));

/**
 * What a slot runs on here and now. Undefined for an unset slot or one that can't run here, so the
 * caller's own fallback (discovery) takes over; `slotHereNow` also says why.
 */
export const resolveSlot = (
  hosts: AgentHosts["Service"],
  slot: ModelSlot | undefined,
): Effect.Effect<ModelRef | undefined> =>
  slotHereNow(hosts, slot).pipe(Effect.map((here) => here.model));
