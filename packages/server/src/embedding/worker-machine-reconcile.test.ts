// The machines a signed-in server keeps for the person that this app forgot: released once every
// thread here placed on one is over, through a fake app over the real port, no network.

import { describe, expect, it } from "@effect/vitest";
import type { HostId, Thread, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { fakeApp, SERVER } from "./signed-in-fixtures.ts";
import { bridgeWorkerMachines } from "./signed-in-workers.ts";
import { atWork } from "./worker-machine-release.ts";
import { RECONCILE_TOLD_FOR_MS, releaseForgotten } from "./worker-machine-reconcile.ts";

type Placed = Pick<
  Thread,
  "id" | "checkout" | "currentCheckout" | "spawnedBy" | "parked" | "runWatches"
>;
const placed = (id: string, machine: string, extra: Partial<Placed> = {}): Placed =>
  ({
    id: id as ThreadId,
    checkout: { path: `/w/${id}`, hostId: `host-${machine}` as HostId },
    spawnedBy: { threadId: "orch" as ThreadId, feature: "f", placement: { machine } },
    ...extra,
  }) as Placed;

const listed = [
  { name: "worker-aaaaaaaaaa", size: "large", running: true, workers: [] },
  { name: "worker-bbbbbbbbbb", size: "large", running: true, workers: [] },
  { name: "worker-cccccccccc", size: "large", running: true, workers: [] },
  { name: "worker-dddddddddd", size: "large", running: false, released: true, workers: [] },
  { name: "worker-eeeeeeeeee", size: "large", running: true, workers: ["seat-1"] },
  { name: "worker-ffffffffff", size: "large", running: true, workers: [] },
  { name: "worker-1111111111", size: "large", running: false, workers: [] },
];
const threads = [
  placed("t-a", "worker-aaaaaaaaaa", { parked: true }),
  placed("t-b1", "worker-bbbbbbbbbb", { parked: true }),
  placed("t-b2", "worker-bbbbbbbbbb"),
  placed("t-c", "worker-cccccccccc", { parked: true }),
  placed("t-d", "worker-dddddddddd", { parked: true }),
  placed("t-e", "worker-eeeeeeeeee", { parked: true }),
  placed("t-1", "worker-1111111111", { parked: true }),
  placed("t-watched", "worker-1111111111", { parked: true, runWatches: [{ id: "w" }] } as never),
];

const server = (all: boolean) =>
  fakeApp({
    answer: ({ call, body }) =>
      call === "machines"
        ? !all && body["all"] !== undefined
          ? { status: 400, body: { code: "invalid_request" } }
          : { status: 200, body: { machines: listed } }
        : { status: 200, body: { known: true, released: true } },
  });

describe("a worker machine this app forgot", () => {
  it.effect(
    "is released once every thread here placed on it is over, and no other machine is",
    () =>
      Effect.gen(function* () {
        for (const all of [true, false]) {
          const app = server(all);
          const told = new Map<string, number>();
          let clock = 1_000_000;
          const found = {
            registered: new Set(["worker-cccccccccc"]),
            threads,
            over: (thread: Placed) => !atWork(thread, new Set(), new Set()),
          };
          const reconcile = () =>
            releaseForgotten(bridgeWorkerMachines(app.port), SERVER, found, told, {
              now: () => clock,
              gapMs: 0,
            });
          yield* reconcile();
          // A server that doesn't know `all` is asked again for its own list.
          expect(
            app.calls.filter((each) => each.call === "machines").map((each) => each.body),
          ).toEqual(all ? [{ all: true }] : [{ all: true }, {}]);
          // Not one a thread here still works on (bbbb), one registered here (cccc), one released
          // there (dddd), one a worker is seated on (eeee), one no thread here was placed on (ffff),
          // nor one an archived worker still has a run watched on (1111).
          const releases = app.calls.filter((each) => each.call === "release");
          expect(releases.map((each) => [each.body["name"], each.body["released"]])).toEqual([
            ["worker-aaaaaaaaaa", true],
          ]);
          // Told once: not again until its release could have been taken back.
          yield* reconcile();
          expect(app.calls.filter((each) => each.call === "release")).toHaveLength(1);
          clock += RECONCILE_TOLD_FOR_MS;
          yield* reconcile();
          expect(app.calls.filter((each) => each.call === "release")).toHaveLength(2);
        }
      }),
  );

  it.effect(
    "is looked for only while something else uses the server, and told whether it was",
    () =>
      Effect.gen(function* () {
        let held = false;
        const app = fakeApp({
          held: () => held,
          answer: () => ({ status: 200, body: { machines: [] } }),
        });
        const found = { registered: new Set<string>(), threads, over: () => true };
        const reconcile = releaseForgotten(
          bridgeWorkerMachines(app.port),
          SERVER,
          found,
          new Map(),
          { gapMs: 0 },
        );
        expect(yield* reconcile).toBe(false);
        expect(app.calls).toEqual([]);
        held = true;
        expect(yield* reconcile).toBe(true);
        expect(app.calls.map((each) => each.call)).toEqual(["machines"]);
      }),
  );

  it.effect("stops releasing when the server rate-limits it", () =>
    Effect.gen(function* () {
      const app = fakeApp({
        answer: ({ call }) =>
          call === "machines"
            ? {
                status: 200,
                body: {
                  machines: ["2222222222", "3333333333"].map((id) => ({
                    name: `worker-${id}`,
                    running: true,
                    workers: [],
                  })),
                },
              }
            : { status: 429, body: {} },
      });
      yield* releaseForgotten(
        bridgeWorkerMachines(app.port),
        SERVER,
        {
          registered: new Set(),
          threads: [
            placed("t-2", "worker-2222222222", { parked: true }),
            placed("t-3", "worker-3333333333", { parked: true }),
          ],
          over: (thread: Placed) => !atWork(thread, new Set(), new Set()),
        },
        new Map(),
        { gapMs: 0 },
      );
      expect(app.calls.filter((each) => each.call === "release")).toHaveLength(1);
    }),
  );
});
