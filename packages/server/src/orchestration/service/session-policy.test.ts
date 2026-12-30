import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_CHARTER, DEFAULT_SETTINGS, HostId, ThreadId, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { OrchestrationKit } from "./kit.ts";
import { makeSessionPolicy } from "./session-policy.ts";

const HOST = HostId.make("m-0123456789abcdef01234567");

const worker = {
  id: ThreadId.make("worker"),
  model: { agent: "claude" },
  spawnedBy: { threadId: ThreadId.make("orchestrator"), feature: "f" },
  checkout: { hostId: HOST, path: "/work/f" },
} as unknown as Thread;

/** What a worker on a machine of kind `onDemand` is told as its session opens. */
const toldOn = (onDemand: "personal" | "thread" | "worker" | undefined) =>
  makeSessionPolicy({
    config: {},
    store: { getSettings: Effect.succeed(DEFAULT_SETTINGS) },
    findWorkspace: () =>
      Effect.succeed({
        workspace: { orchestratorThreadId: "orchestrator" },
        charter: DEFAULT_CHARTER,
      }),
    findThread: () => Effect.succeed(undefined),
    joinedMachines: () => [
      { id: HOST, name: "box", ...(onDemand === undefined ? {} : { onDemand }) },
    ],
  } as unknown as OrchestrationKit)
    .policyFor(worker)
    .pipe(Effect.map((policy) => policy.instructions ?? ""));

describe("what a worker is told of the machine it is on", () => {
  it.effect("asks for a turn on its orchestrator's hosted machine", () =>
    Effect.gen(function* () {
      for (const kind of ["personal", "thread"] as const)
        expect(yield* toldOn(kind)).toContain("a turn, not more memory");
    }),
  );

  it.effect("asks for room on a workers' machine, and nothing on one a person joined", () =>
    Effect.gen(function* () {
      const own = yield* toldOn("worker");
      expect(own).toContain("`request_resources`");
      expect(own).not.toContain("a turn, not more memory");
      expect(yield* toldOn(undefined)).not.toContain("`request_resources`");
    }),
  );
});
