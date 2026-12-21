import { describe, expect, it } from "@effect/vitest";
import { HostUnavailable, LOCAL_HOST_ID } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { followingSessions } from "./following-sessions.ts";
import type { HostConnection, HostSessionsConnection } from "./protocol.ts";

const connectionAnswering = (steers: Array<string>, answer: HostFailed, gone: boolean) =>
  ({
    hello: { capabilities: ["deliveries"] },
    sessions: {
      steer: (_handle: string, input: { readonly text: string }) =>
        Effect.suspend(() => {
          steers.push(input.text);
          return Effect.fail(answer);
        }),
    } as unknown as HostSessionsConnection,
    gone: () => gone,
  }) as unknown as HostConnection;

/** A machine whose first connection loses the steer's answer, then `next` (or none) dials in. */
const lostOnce = (first: HostFailed, next?: HostFailed) => {
  const steers: Array<string> = [];
  const connections = [
    connectionAnswering(steers, first, true),
    ...(next === undefined ? [] : [connectionAnswering(steers, next, false)]),
  ];
  let dials = 0;
  const current = Effect.suspend(() => {
    const live = connections[dials++];
    return live === undefined
      ? Effect.fail(new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "not back" }))
      : Effect.succeed(live);
  });
  return { steers, following: followingSessions(current, { reattachMs: 2_000, callMs: 20 }) };
};

describe("followingSessions: a steer whose answer was lost", () => {
  it.live("stays unconfirmed when its machine doesn't dial in again", () =>
    Effect.gen(function* () {
      const { steers, following } = lostOnce(
        new HostFailed({ message: "The host isn't answering.", steerUnconfirmed: true }),
      );
      const failed = yield* Effect.flip(
        following.steer("h", { text: "B" }, { deliveryId: "d-b", interrupt: false }),
      );
      expect(failed.steerUnconfirmed).toBe(true);
      expect(steers).toEqual(["B"]);
    }),
  );

  it.live("stays unconfirmed when a restarted host answers it has no such session", () =>
    Effect.gen(function* () {
      const { steers, following } = lostOnce(
        new HostFailed({ message: "The host isn't answering.", steerUnconfirmed: true }),
        new HostFailed({ message: "No agent session h." }),
      );
      const failed = yield* Effect.flip(
        following.steer("h", { text: "B" }, { deliveryId: "d-b", interrupt: false }),
      );
      expect(failed.steerUnconfirmed).toBe(true);
      expect(steers).toEqual(["B", "B"]);
    }),
  );

  it.live("fails as before, without the flag, when the steer never reached a host", () =>
    Effect.gen(function* () {
      const following = followingSessions(
        Effect.fail(new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "not here" })),
        { reattachMs: 20, callMs: 20 },
      );
      const failed = yield* Effect.flip(
        following.steer("h", { text: "B" }, { deliveryId: "d-b", interrupt: false }),
      );
      expect(failed.steerUnconfirmed).toBeUndefined();
    }),
  );
});
