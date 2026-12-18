import type { AgentHosts } from "./agent-hosts.ts";
import { accountOf, machineAccountScope } from "./limit-wait.ts";
import { LOCAL_HOST_ID, type Thread, type HostUnavailable, sessionHostOf } from "@gram/contracts";
import * as Effect from "effect/Effect";
const keyOf = (thread: Thread) => JSON.stringify([sessionHostOf(thread), thread.model.agent]);

const subscriptionKey = (thread: Thread, account: string) => {
  if (
    thread.model.agent !== "antigravity" ||
    thread.model.profileId !== undefined ||
    !account.startsWith("antigravity//")
  )
    return accountOf(thread.model);
  const scope = account.indexOf('/"');
  return scope === -1 ? account : account.slice(0, scope);
};

/** Remember successful observations. Missing metadata and probe failures are never a switch. */
export const makeAccountScopes = (
  hosts: AgentHosts["Service"],
  threads: ReadonlyArray<Thread>,
  scopeFor: (machine: string, login: string) => string,
  machineHosts?: (thread: Thread) => Effect.Effect<AgentHosts["Service"], HostUnavailable>,
  onChange?: (account: string) => Effect.Effect<void>,
) => {
  const known = new Map<string, string | undefined>();
  for (const thread of threads.toSorted(
    (a, b) => (a.limitWait?.since ?? 0) - (b.limitWait?.since ?? 0),
  )) {
    const wait = thread.limitWait;
    if (
      wait === undefined ||
      wait.cleared !== undefined ||
      wait.cancelled === true ||
      thread.model.profileId !== undefined
    )
      continue;
    const prefix = subscriptionKey(thread, wait.account);
    if (wait.account === prefix && sessionHostOf(thread) === LOCAL_HOST_ID)
      known.set(keyOf(thread), undefined);
    else if (wait.account.startsWith(`${prefix}/"`)) {
      try {
        const scope: unknown = JSON.parse(wait.account.slice(prefix.length + 1));
        if (typeof scope !== "string") continue;
        const pair: unknown = JSON.parse(scope);
        if (
          Array.isArray(pair) &&
          pair[0] === sessionHostOf(thread) &&
          typeof pair[1] === "string" &&
          !pair[1].startsWith("thread:")
        )
          known.set(keyOf(thread), scope);
      } catch (_anUnrecognizedLegacyScopeIsNotIdentityEvidence) {}
    }
  }
  const observe = (thread: Thread) =>
    Effect.gen(function* () {
      const machine = sessionHostOf(thread);
      const key = keyOf(thread);
      const fallback = () =>
        known.has(key)
          ? known.get(key)
          : machineAccountScope(
              machine,
              machine === LOCAL_HOST_ID ? `thread:${thread.id}` : "unknown",
            );
      const failedScope = () => (machine === LOCAL_HOST_ID ? known.get(key) : fallback());
      if (thread.model.profileId !== undefined)
        return {
          scope: machine === LOCAL_HOST_ID ? undefined : machineAccountScope(machine, "gateway"),
          confirmed: false,
        };
      if (machine !== LOCAL_HOST_ID && machineHosts === undefined)
        return { scope: fallback(), confirmed: false };
      const onMachine = yield* (machineHosts?.(thread) ?? Effect.succeed(hosts)).pipe(
        Effect.result,
      );
      if (onMachine._tag === "Failure") return { scope: fallback(), confirmed: false };
      const host = yield* onMachine.success.get(thread.model.agent).pipe(Effect.result);
      if (host._tag === "Failure") return { scope: failedScope(), confirmed: false };
      if (host.success.readAccountScope === undefined)
        return { scope: failedScope(), confirmed: false };
      const probe = yield* host.success.readAccountScope.pipe(Effect.result);
      if (probe._tag === "Failure") return { scope: failedScope(), confirmed: false };
      if (probe.success === undefined) return { scope: fallback(), confirmed: false };
      const scope = scopeFor(machine, probe.success);
      const previous = known.get(key);
      const changed = known.has(key) && previous !== scope;
      known.set(key, scope);
      if (changed)
        yield* onChange?.(accountOf({ ...thread.model, accountScope: previous })) ?? Effect.void;
      return { scope, confirmed: true };
    });
  return {
    scopeFor: (thread: Thread) => observe(thread).pipe(Effect.map((result) => result.scope)),
    quotaFor: (thread: Thread) =>
      observe(thread).pipe(
        Effect.map((result) => accountOf({ ...thread.model, accountScope: result.scope })),
      ),
    changed: (thread: Thread, previous: string) =>
      observe(thread).pipe(
        Effect.map(
          (result) =>
            result.confirmed &&
            subscriptionKey(thread, previous) + "/" + JSON.stringify(result.scope) !== previous,
        ),
      ),
    remember: (thread: Thread, login: string, previous: string | undefined) => {
      const machine = sessionHostOf(thread);
      const scope = scopeFor(machine, login);
      if (!known.has(keyOf(thread)) || (machine !== LOCAL_HOST_ID && scope !== previous))
        known.set(keyOf(thread), scope);
      return scope;
    },
  };
};
