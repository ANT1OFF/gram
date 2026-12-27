import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import type { KeptWork, StopPrepared } from "../host/stop-prepare.ts";
import { PAUSE_ACTS_WITHIN_MS, pauseRelayed, type RelayedPauseDeps } from "./signed-in-pause.ts";

const NOW = 1_800_000_000_000;
const RUN = { sandboxId: "sbx_one", generation: 3 };
const MACHINE = {
  id: "m-worker",
  name: "worker-0123abcd",
  via: "https://provider.test",
  account: "acct_12345678",
};
const folder = (over: Partial<KeptWork> = {}): KeptWork => ({
  threadId: ThreadId.make("t1"),
  cwd: "/w/repo",
  pushed: true,
  ...over,
});

type Answered = { readonly status: number; readonly body: unknown } | "unanswered";

/** A provider and a machine that answer as told, the machine readied by an unforced stop. */
const world = (
  options: {
    readonly statuses?: ReadonlyArray<Answered>;
    readonly pause?: Answered;
    readonly prepared?: Partial<StopPrepared> | "failed";
    readonly readied?: boolean;
  } = {},
) => {
  const calls: Array<{ call: string; body: unknown; account?: unknown; run?: unknown }> = [];
  const did: string[] = [];
  const statuses = [...(options.statuses ?? [])];
  const answer = (said: Answered) =>
    said === "unanswered"
      ? { ok: false as const, why: "The desktop app didn't answer." }
      : { ok: true as const, ...said };
  const deps: RelayedPauseDeps = {
    port: {
      call: (_origin, call, body, { account, run } = {}) =>
        Effect.sync(() => {
          calls.push({ call, body, account, ...(run === undefined ? {} : { run }) });
          return answer(
            call === "status"
              ? (statuses.shift() ?? { status: 200, body: { phase: "running", ...RUN } })
              : (options.pause ?? { status: 200, body: { paused: true } }),
          );
        }),
    },
    prepare: () =>
      Effect.suspend(() => {
        did.push("prepare");
        return options.prepared === "failed"
          ? Effect.fail("away")
          : Effect.succeed({
              idle: true,
              idleChecked: true as const,
              busy: {} as StopPrepared["busy"],
              kept: [folder()],
              working: [],
              ...options.prepared,
            });
      }),
    readied: () => options.readied ?? true,
    takeBack: () => Effect.sync(() => void did.push("takeBack")),
  };
  return { calls, did, pause: pauseRelayed(deps, MACHINE, () => NOW) };
};

describe("pausing a relayed worker machine", () => {
  it.effect("readies it, then asks its server to pause the run its status named", () =>
    Effect.gen(function* () {
      const { pause, calls, did } = world({
        prepared: {
          kept: [
            folder(),
            folder({ pushed: false, caughtUp: true }),
            folder({ pushed: false, note: "/w/notes is not a git repository" }),
          ],
        },
      });
      expect(yield* pause).toEqual({ kind: "accepted" });
      expect(did).toEqual(["prepare"]);
      const { account, name } = MACHINE;
      expect(calls).toEqual([
        { call: "status", body: { name }, account },
        {
          call: "pause",
          body: { name, notAfter: NOW + PAUSE_ACTS_WITHIN_MS },
          account,
          run: RUN,
        },
      ]);
    }),
  );

  it.effect("readies nothing its server doesn't say runs, or wants moved", () =>
    Effect.gen(function* () {
      for (const [status, answer] of [
        ["unanswered", { kind: "failed" }],
        [{ status: 503, body: {} }, { kind: "failed" }],
        [
          { status: 200, body: { phase: "stopped", ...RUN } },
          { kind: "refused", code: "not_running" },
        ],
        [
          {
            status: 200,
            body: { phase: "running", ...RUN, moveRequested: "2027-01-15T08:00:00Z" },
          },
          { kind: "refused", code: "moving" },
        ],
      ] as const) {
        const { pause, did } = world({ statuses: [status] });
        expect(yield* pause).toEqual(answer);
        expect(did).toEqual([]);
      }
    }),
  );

  it.effect("asks nothing of a machine that isn't idle or couldn't be readied", () =>
    Effect.gen(function* () {
      for (const prepared of [{ idle: false }, "failed"] as const) {
        const { pause, calls, did } = world({ prepared });
        expect((yield* pause).kind).not.toBe("accepted");
        expect(calls.map((each) => each.call)).toEqual(["status"]);
        expect(did).toEqual(["prepare"]);
      }
    }),
  );

  it.effect("takes the stop back when work isn't kept, or the machine is wanted meanwhile", () =>
    Effect.gen(function* () {
      const { idleChecked: _checked, ...unchecked } = { idleChecked: undefined, idle: true };
      for (const options of [
        { prepared: { kept: [folder(), folder({ pushed: false, note: "The push failed." })] } },
        { prepared: { note: "3 more folders than one stop keeps were left as they are." } },
        { prepared: { ...unchecked, idleChecked: undefined as never } },
        { readied: false },
      ]) {
        const { pause, calls, did } = world(options);
        expect(yield* pause).toEqual({ kind: "refused", code: "not_readied" });
        expect(calls.map((each) => each.call)).toEqual(["status"]);
        expect(did).toEqual(["prepare", "takeBack"]);
      }
    }),
  );

  it.effect("takes the stop back when its server says no, or is one from before pauses", () =>
    Effect.gen(function* () {
      for (const [said, answer] of [
        [
          { status: 200, body: { paused: false, code: "shared" } },
          { kind: "refused", code: "shared" },
        ],
        [
          { status: 200, body: { code: "superseded" } },
          { kind: "refused", code: "superseded" },
        ],
        [
          { status: 200, body: {} },
          { kind: "refused", code: "not_paused" },
        ],
        [{ status: 404, body: {} }, { kind: "notOffered" }],
        [{ status: 429, body: {} }, { kind: "failed" }],
      ] as const) {
        const { pause, did } = world({ pause: said });
        expect(yield* pause).toEqual(answer);
        expect(did).toEqual(["prepare", "takeBack"]);
      }
    }),
  );

  it.effect("holds the stop while a lost pause may still act, then goes by what became of it", () =>
    Effect.gen(function* () {
      const running = { status: 200, body: { phase: "running", ...RUN } };
      for (const [after, answer, did] of [
        [running, { kind: "failed" }, ["prepare", "takeBack"]],
        ["unanswered", { kind: "failed" }, ["prepare", "takeBack"]],
        [{ status: 200, body: { phase: "stopped", ...RUN } }, { kind: "accepted" }, ["prepare"]],
      ] as const) {
        const w = world({ statuses: [running, after], pause: "unanswered" });
        const fiber = yield* Effect.forkScoped(w.pause);
        yield* TestClock.adjust(PAUSE_ACTS_WITHIN_MS);
        expect(w.did).toEqual(["prepare"]);
        yield* TestClock.adjust(PAUSE_ACTS_WITHIN_MS);
        expect(yield* Fiber.join(fiber)).toEqual(answer);
        expect(w.did).toEqual(did);
      }
    }),
  );
});
