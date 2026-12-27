import { HostId, type Thread, type ThreadError, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { makeStopMarks } from "../host/stop-marks.ts";
import type { IdleSpan } from "./idle-measure.ts";
import { ASK_BACK_AFTER_MS, makeFirstSeen, makeIdlePauser } from "./idle-pause-live.ts";
import type { PauseRecord } from "./idle-pause.ts";
import { MODEL_ERROR_REST_MS } from "../runtime/thread-error.ts";
import { type Machine, makeSampler, type SamplerDeps } from "./idle-sampler.ts";

const ID = "m-worker";
const THREAD = ThreadId.make("t-worker");

/** A hosted machine away with a queued item, or online with a merged worker's job. */
const world = (
  job?: "queued" | "running" | "exited" | "lost",
  lastError?: (now: number) => ThreadError,
  online = job !== undefined,
) => {
  let now = 1_800_000_000_000;
  let spans: ReadonlyArray<IdleSpan> = [];
  let pauses: ReadonlyArray<PauseRecord> = [];
  const askedBack: string[] = [];
  const machine = {
    id: ID,
    ...(online ? { onlineSince: now } : {}),
    name: "worker-0123456789",
    owner: "person_ada",
    onDemand: "worker",
  } as unknown as Machine;
  const thread = {
    id: THREAD,
    ...(lastError === undefined ? {} : { lastError: lastError(now) }),
    ...(job
      ? {
          workspaceId: "workspace",
          jobs: [
            {
              id: "job",
              label: "compile",
              host: machine.name,
              startedAt: now,
              state: job,
              tail: "",
            },
          ],
        }
      : {}),
    checkout: { kind: "worktree", hostId: HostId.make(ID), path: "/work/t" },
    spawnedBy: { threadId: ThreadId.make("t-orch"), feature: "f" },
  } as unknown as Thread;
  const stops = makeStopMarks(() => now);
  const pauser = makeIdlePauser({
    hosts: undefined,
    remote: { stops, moves: { said: () => undefined, of: () => undefined }, list: () => [] },
    store: { get: () => pauses, set: (next) => Effect.sync(() => void (pauses = next)) },
    askBack: (id, owing) => Effect.sync(() => void askedBack.push(`${id} ${owing.join(",")}`)),
    now: () => now,
  });
  const deps = {
    remote: { connection: () => Effect.fail(new Error("away")) },
    store: { listThreads: Effect.succeed([thread]), listThreadWakes: Effect.succeed([]) },
    orchestration: {
      ledger: () =>
        job
          ? Effect.succeed({
              features: [{ workers: [{ threadId: THREAD, state: "merged", status: "idle" }] }],
            })
          : Effect.fail(new Error("no ledger")),
    },
    runtimes: {
      summaryOf: () =>
        Effect.succeed({
          status: "idle",
          queue: job ? [] : [{ id: "q-1", input: { text: "CI finished" } }],
          pendingRequests: [],
        }),
    },
    ports: online ? { terminalBusyNow: () => Effect.succeed(false) } : undefined,
    spans: {
      get: () => spans,
      set: (next: ReadonlyArray<IdleSpan>) => Effect.sync(() => void (spans = next)),
    },
    queued: makeFirstSeen(),
    pauser,
    measured: () => [{ machine, kind: "hosted" as const }],
    now: () => now,
  } as unknown as SamplerDeps;
  return {
    sample: makeSampler(deps),
    spans: () => spans,
    askedBack,
    advance: (ms: number) => (now += ms),
  };
};

const refused = (at: number): ThreadError => ({
  kind: "modelUnavailable",
  retryable: false,
  text: "The provider can't serve this model.",
  at,
});

describe("a sample of the worker machines", () => {
  it("counts a merged worker's job as blocking the online machine until the job ends", async () => {
    for (const state of ["queued", "running", "exited", "lost"] as const) {
      const w = world(state);
      await Effect.runPromise(w.sample);
      expect(w.spans()).toMatchObject([
        state === "running" || state === "queued"
          ? { state: "blocked", blockers: ["background"] }
          : { state: "finished", blockers: [] },
      ]);
    }
  });

  it("asks an away machine back once a queued item has waited on it, counted from when first seen", async () => {
    const w = world();
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([]);
    w.advance(ASK_BACK_AFTER_MS);
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([`${ID} ${THREAD}`]);
  });

  it("counts what waits for an agent that can't run its model as work only after a day", async () => {
    const w = world(undefined, refused, true);
    await Effect.runPromise(w.sample);
    expect(w.spans()).toMatchObject([{ state: "eligible", blockers: [] }]);
    w.advance(MODEL_ERROR_REST_MS);
    await Effect.runPromise(w.sample);
    expect(w.spans().at(-1)).toMatchObject({ state: "blocked", blockers: ["queued"] });
  });

  it("leaves a machine away for a day when its thread's agent can't run its model", async () => {
    const w = world(undefined, refused);
    await Effect.runPromise(w.sample);
    w.advance(ASK_BACK_AFTER_MS);
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([]);
    w.advance(MODEL_ERROR_REST_MS);
    await Effect.runPromise(w.sample);
    w.advance(ASK_BACK_AFTER_MS);
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([`${ID} ${THREAD}`]);
  });
});
