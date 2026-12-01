import { HostId, type Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { makeStopMarks } from "../host/stop-marks.ts";
import type { IdleSpan } from "./idle-measure.ts";
import { ASK_BACK_AFTER_MS, makeFirstSeen, makeIdlePauser } from "./idle-pause-live.ts";
import type { PauseRecord } from "./idle-pause.ts";
import { type Machine, makeSampler, type SamplerDeps } from "./idle-sampler.ts";

const ID = "m-worker";
const THREAD = ThreadId.make("t-worker");

/** A hosted worker's machine, away, its one worker owing it one queued item. */
const world = () => {
  let now = 1_800_000_000_000;
  let spans: ReadonlyArray<IdleSpan> = [];
  let pauses: ReadonlyArray<PauseRecord> = [];
  const askedBack: string[] = [];
  const machine = {
    id: ID,
    name: "worker-0123456789",
    owner: "person_ada",
    onDemand: "worker",
  } as unknown as Machine;
  const thread = {
    id: THREAD,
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
    orchestration: { ledger: () => Effect.fail(new Error("no ledger")) },
    runtimes: {
      summaryOf: () =>
        Effect.succeed({
          status: "idle",
          queue: [{ id: "q-1", input: { text: "CI finished" } }],
          pendingRequests: [],
        }),
    },
    ports: undefined,
    spans: {
      get: () => spans,
      set: (next: ReadonlyArray<IdleSpan>) => Effect.sync(() => void (spans = next)),
    },
    queued: makeFirstSeen(),
    pauser,
    measured: () => [{ machine, kind: "hosted" as const }],
    now: () => now,
  } as unknown as SamplerDeps;
  return { sample: makeSampler(deps), askedBack, advance: (ms: number) => (now += ms) };
};

describe("a sample of the worker machines", () => {
  it("asks an away machine back once a queued item has waited on it, counted from when first seen", async () => {
    const w = world();
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([]);
    w.advance(ASK_BACK_AFTER_MS);
    await Effect.runPromise(w.sample);
    expect(w.askedBack).toEqual([`${ID} ${THREAD}`]);
  });
});
