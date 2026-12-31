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

/** What a thread is told where `portUrl` says its ports open. */
const toldOfPorts = (
  portUrl: string | undefined,
  thread: Partial<Thread>,
  machine: object = { name: "box" },
) =>
  makeSessionPolicy({
    config: portUrl === undefined ? {} : { threadPortUrl: portUrl },
    store: { getSettings: Effect.succeed(DEFAULT_SETTINGS) },
    findWorkspace: () => Effect.succeed(undefined),
    joinedMachines: () => [{ id: HOST, ...machine }],
  } as unknown as OrchestrationKit)
    .policyFor({
      id: ThreadId.make("0f5e6a1c-2b3d-4e5f-8a9b-0c1d2e3f4a5b"),
      model: { agent: "claude" },
      checkout: { hostId: HOST, path: "/work/f" },
      ...thread,
    } as unknown as Thread)
    .pipe(Effect.map((policy) => policy.instructions ?? ""));

it.effect("reads the same on the machine that takes a provisioned one's place", () =>
  Effect.gen(function* () {
    const told = yield* toldOfPorts(undefined, {}, { name: "box-1", kind: "provisioned" });
    expect(told).toContain("You run on a hosted machine");
    const next = yield* toldOfPorts(undefined, {}, { name: "box-2", kind: "provisioned" });
    expect(next).toBe(told);
  }),
);

describe("the link to a port of a thread's work", () => {
  const PORT_URL = "https://$port-$threadHex-acme.apps.example/";

  it.effect("is told as the thread's own address, beside where it runs", () =>
    Effect.gen(function* () {
      const told = yield* toldOfPorts(PORT_URL, {});
      expect(told).toContain("You run on box");
      expect(told).toContain(
        "`https://<port>-0f5e6a1c2b3d4e5f8a9b0c1d2e3f4a5b-acme.apps.example/`",
      );
    }),
  );

  it.effect("is told to no thread that has none", () =>
    Effect.gen(function* () {
      const none = [
        yield* toldOfPorts(undefined, {}),
        yield* toldOfPorts(PORT_URL, { id: ThreadId.make("merge-1") }),
        yield* toldOfPorts(PORT_URL, { checkout: { kind: "main", path: "/work/f" } }),
        yield* toldOfPorts(PORT_URL, { role: "dream" }),
      ];
      for (const told of none) expect(told).not.toContain("<port>");
    }),
  );
});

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
