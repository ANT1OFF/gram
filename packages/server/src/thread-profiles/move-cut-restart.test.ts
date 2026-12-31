import { expect, it } from "vitest";
import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  HostId,
  HostUnavailable,
  type Thread,
  ThreadId,
  TurnId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import { makeKeyedLock } from "../git/keyed-lock.ts";
import type { WorkerHost } from "../host/worker-host.ts";
import { makeThreadMover } from "./move.ts";

it.each([
  ["next", "interrupted"],
  ["another", "interrupted"],
  ["next", "completed"],
] as const)(
  "completes an interrupted dispatch once on retry on %s, for a turn that %s",
  async (retry, reason) => {
    const id = ThreadId.make("0b6c1d1e-6a39-4c8a-9a4e-6f2b8c1d2e3f");
    const from = HostId.make("gone");
    let to = HostId.make("next");
    const path = "/sandbox/repos/.threads/" + id;
    let saved = { id, checkout: { kind: "main", path, hostId: from }, profile: {} } as Thread;
    const sent: ThreadId[] = [];
    let entered = false;
    const move = (interrupt: boolean) =>
      makeThreadMover({
        starting: makeKeyedLock<ThreadId>(),
        store: {
          getSettings: Effect.succeed(
            applySettingsPatch(DEFAULT_SETTINGS, { hosting: { enabled: true } }),
          ),
          getThread: () => Effect.succeed(saved),
          lastTurn: () =>
            Effect.succeed({
              threadId: id,
              id: TurnId.make("turn-1"),
              startedAt: 1,
              endedAt: 2,
              reason,
            }),
          updateThread: (_, change) => Effect.sync(() => (saved = change(saved, undefined))),
          listClosed: Effect.succeed([]),
        },
        placeAwaited: () => Effect.die("already placed"),
        machines: { get: (hostId) => ({ id: hostId, name: hostId }) },
        hosts: {
          get: (hostId) =>
            hostId === to
              ? Effect.succeed({
                  id: hostId,
                  name: hostId,
                  threadPlaces: { make: () => Effect.succeed({ path }), remove: () => Effect.void },
                } as unknown as WorkerHost)
              : Effect.fail(new HostUnavailable({ hostId, message: "offline" })),
        },
        runtimes: {
          relocate: (_, plan) =>
            Effect.gen(function* () {
              const checkout = yield* plan.prepare;
              saved = { ...(plan.rewrite?.(saved) ?? saved), checkout };
              return saved;
            }),
        },
        lostTurn: {
          // Only the first placement still has an open turn. A fresh server has no in-memory record.
          owed: () => Effect.succeed(saved.checkout.hostId === from),
          send: (threadId, _work, _words, cut) =>
            Effect.gen(function* () {
              expect(cut?.background === true).toBe(reason === "completed");
              entered = true;
              if (interrupt) return yield* Effect.interrupt;
              sent.push(threadId);
            }),
        },
      })(id, to, undefined, { lost: true, keepFolder: true });
    const first = await Effect.runPromiseExit(move(true));
    expect(first._tag).toBe("Failure");
    expect(entered).toBe(true);
    expect(saved.checkout.hostId).toBe(to);
    expect(sent).toEqual([]);
    to = HostId.make(retry);
    await Effect.runPromise(move(false));
    await Effect.runPromise(move(false));
    expect(sent).toEqual([id]);
  },
);
