import {
  AgentUnavailable,
  claudeFamilyLabel,
  isClaudeCatalogue,
  isClaudeFamily,
  isTierRef,
  resolveSessionModel,
  slotHere,
  type AvailableModels,
  type ModelRef,
  type ModelSlot,
  type Thread,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

/**
 * Resolves a Claude family alias (`opus`, `sonnet`, `haiku`, `fable`) to the exact id a fresh
 * session runs against what `hosts` lists: when the host lists the alias itself, keeps the alias;
 * when it lists only pinned ids, pins the session to the newest listed model of that family; when
 * it lists a Claude catalogue with no model of that family, fails with `AgentUnavailable` naming
 * the family. Non-Claude, gateway, pinned, and non-Claude-catalogue models pass through unchanged.
 */
export const resolveSessionModelHere = (
  hosts: AgentHosts["Service"],
  model: ModelRef,
): Effect.Effect<ModelRef, AgentUnavailable> =>
  Effect.gen(function* () {
    if (model.agent !== "claude" || model.profileId !== undefined || !isClaudeFamily(model.model)) {
      return model;
    }
    const listed = yield* hosts.get("claude").pipe(
      Effect.flatMap((host) => host.listModels()),
      Effect.option,
    );
    if (Option.isNone(listed) || !isClaudeCatalogue(listed.value)) return model;
    const resolved = resolveSessionModel(model, listed.value);
    if (!resolved.ok) {
      return yield* new AgentUnavailable({
        agent: "claude",
        reason: "startup-failed",
        message: `Claude Code doesn't offer any ${claudeFamilyLabel(resolved.family)} (${resolved.family}) model here; pick a model it lists.`,
      });
    }
    return resolved.model;
  });

/**
 * Pins a fresh thread's Claude family alias to the exact model id before its first session opens,
 * storing and publishing the update only if no agent session has opened yet.
 */
export const pinFreshSessionModel = (
  hosts: AgentHosts["Service"],
  store: Pick<ThreadStore["Service"], "updateThread">,
  publishUpsert: (thread: Thread) => Effect.Effect<void>,
  thread: Thread,
  resumeAt?: string | undefined,
): Effect.Effect<Thread, AgentUnavailable> =>
  Effect.gen(function* () {
    if (thread.agentSessionId !== undefined || resumeAt !== undefined) return thread;
    const pinned = yield* resolveSessionModelHere(hosts, thread.model);
    if (pinned.model === thread.model.model) return thread;
    const updated = yield* store
      .updateThread(thread.id, (current) =>
        current.agentSessionId === undefined ? { ...current, model: pinned } : current,
      )
      .pipe(Effect.orElseSucceed(() => ({ ...thread, model: pinned })));
    yield* publishUpsert(updated);
    return updated;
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
