import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { EventHub } from "../events/event-hub.ts";
import { AppActivity, pollWhileShown } from "../git/activity.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { AgentHosts } from "../runtime/agent-hosts.ts";
import { UsageLimitReadings } from "./limit-readings.ts";
import { isFolderProject, isLocalHost, LOCAL_HOST_ID, sessionHostOf } from "@gram/contracts";
import { machineAccountScope } from "../runtime/limit-wait.ts";

export const LIMIT_POLL_MS = 60_000;
const LIMIT_REFRESH_QUIET_MS = 10_000;
/**
 * How often limits are read while a thread waits on one and no recent read came from the window,
 * so a wait ends once the readings show the limit lifted, with nobody looking.
 */
export const LIMIT_WAIT_POLL_MS = 5 * 60_000;
/**
 * How often Copilot's quota is read at most: each read starts Copilot's runtime (a process from a
 * 243 MB tree), and its quota is monthly.
 */
export const COPILOT_LIMIT_POLL_MS = 10 * 60_000;
/**
 * How often Antigravity's quota is read at most: each read starts `agy usage --json`, which
 * unpacks a large runtime.
 */
export const ANTIGRAVITY_LIMIT_POLL_MS = 5 * 60_000;

/** Polls subscription metadata only. No session, model turn, gateway or helper context. */
export class UsageLimitPoller extends Context.Service<
  UsageLimitPoller,
  {
    readonly refresh: Effect.Effect<void>;
  }
>()("@gram/server/UsageLimitPoller") {
  static readonly layer = Layer.effect(
    UsageLimitPoller,
    Effect.gen(function* () {
      const hosts = yield* AgentHosts;
      const readings = yield* UsageLimitReadings;
      const hub = yield* EventHub;
      const store = yield* Effect.serviceOption(ThreadStore);
      const lock = yield* Semaphore.make(1);
      let lastAt = -Infinity;
      let copilotAt = -Infinity;
      let antigravityAt = -Infinity;
      const antigravityInUse = Effect.gen(function* () {
        if (Option.isNone(store)) return false;
        const [threads, settings, workspaces, projects] = yield* Effect.all([
          store.value.listThreads,
          store.value.getSettings,
          store.value.listWorkspaces,
          store.value.listProjects,
        ]);
        const isLocalThread = (thread: (typeof threads)[number]) =>
          thread.awaitingMachine === undefined &&
          isLocalHost(thread.checkout) &&
          sessionHostOf(thread) === LOCAL_HOST_ID;
        if (
          threads.some(
            (t) =>
              t.model.agent === "antigravity" &&
              t.model.profileId === undefined &&
              isLocalThread(t),
          )
        )
          return true;
        const savedDefault = settings.agents.defaultModel;
        if (
          savedDefault !== undefined &&
          savedDefault.agent === "antigravity" &&
          (!("profileId" in savedDefault) || savedDefault.profileId === undefined)
        )
          return true;
        const localProjects = new Set(projects.filter(isFolderProject).map((p) => p.id));
        const threadsById = new Map(threads.map((t) => [t.id, t]));
        return workspaces.some((w) => {
          const hasAntigravity = (w.charter.workerModels ?? []).some(
            (m) => m.agent === "antigravity" && (!("profileId" in m) || m.profileId === undefined),
          );
          if (!hasAntigravity) return false;
          const orchestrator =
            w.workspace.orchestratorThreadId === undefined
              ? undefined
              : threadsById.get(w.workspace.orchestratorThreadId);
          if (orchestrator !== undefined) return isLocalThread(orchestrator);
          return w.workspace.projectIds.some((id) => localProjects.has(id));
        });
      });
      const refresh = lock.withPermits(1)(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          if (at - lastAt < LIMIT_REFRESH_QUIET_MS) return;
          lastAt = at;
          yield* Effect.forEach(
            ["claude", "codex", "grok", "copilot", "antigravity"] as const,
            (agent) =>
              Effect.gen(function* () {
                if (agent === "copilot") {
                  if (at - copilotAt < COPILOT_LIMIT_POLL_MS) return;
                  copilotAt = at;
                }
                if (agent === "antigravity") {
                  if (at - antigravityAt < ANTIGRAVITY_LIMIT_POLL_MS) return;
                  if (!(yield* antigravityInUse)) return;
                  antigravityAt = at;
                }
                const host = yield* hosts.get(agent).pipe(Effect.option);
                if (host._tag === "None" || host.value.readSubscriptionLimits === undefined) return;
                const beforeQuery = yield* readings.all ?? readings.current;
                const supportsIdentity = host.value.readAccountScope !== undefined;
                const identity = yield* (
                  host.value.readAccountScope ?? Effect.succeed(undefined)
                ).pipe(Effect.result);
                if (identity._tag === "Failure") return;
                const login = identity.success;
                const accountScope = supportsIdentity
                  ? (readings.scopeFor?.(LOCAL_HOST_ID, login ?? "unknown") ??
                    machineAccountScope(LOCAL_HOST_ID, login ?? "unknown"))
                  : undefined;
                const result = yield* host.value.readSubscriptionLimits.pipe(
                  Effect.catch((error) =>
                    error.reason === "not-logged-in" ||
                    error.reason === "api-key-auth" ||
                    error.reason === "third-party-provider"
                      ? Effect.succeed([])
                      : Effect.fail(error),
                  ),
                  Effect.result,
                );
                if (result._tag === "Failure") return;
                const after = yield* (
                  host.value.readAccountScope ?? Effect.succeed(undefined)
                ).pipe(Effect.result);
                if (after._tag === "Failure" || after.success !== login) return;
                yield* readings.replaceSubscription(
                  agent,
                  result.success,
                  beforeQuery,
                  accountScope,
                );
                yield* hub.publish({
                  type: "usageLimits.snapshot",
                  limits: yield* readings.current,
                });
              }),
            { concurrency: 2 },
          );
        }),
      );
      yield* pollWhileShown(yield* Effect.serviceOption(AppActivity), LIMIT_POLL_MS, refresh).pipe(
        Effect.forkScoped,
      );
      if (Option.isSome(store)) {
        yield* Effect.gen(function* () {
          yield* Effect.sleep(Duration.millis(LIMIT_WAIT_POLL_MS));
          if ((yield* Clock.currentTimeMillis) - lastAt < LIMIT_WAIT_POLL_MS) return;
          const waiting = (yield* store.value.listThreads).some(
            ({ limitWait: wait }) =>
              wait?.kind === "limit" && wait.cancelled !== true && wait.cleared === undefined,
          );
          if (waiting) yield* refresh;
        }).pipe(Effect.forever, Effect.forkScoped);
      }
      return { refresh };
    }),
  );
}
