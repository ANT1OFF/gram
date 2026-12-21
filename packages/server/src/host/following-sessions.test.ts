import { describe, expect, it } from "@effect/vitest";
import { HostUnavailable, LOCAL_HOST_ID } from "@gram/contracts";
import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";
import { followingSessions } from "./following-sessions.ts";
import type { HostConnection, HostSessionsConnection } from "./protocol.ts";

const lostOnce = (first: HostFailed) => {
  const steers: Array<string> = [];
  const sessions = {
    steer: (_handle: string, input: { readonly text: string }) =>
      Effect.suspend(() => {
        steers.push(input.text);
        return Effect.fail(first);
      }),
  } as unknown as HostSessionsConnection;
  const live = {
    hello: { capabilities: ["deliveries"] },
    sessions,
    gone: () => true,
  } as unknown as HostConnection;
  let dials = 0;
  const current = Effect.suspend(() =>
    dials++ === 0
      ? Effect.succeed(live)
      : Effect.fail(new HostUnavailable({ hostId: LOCAL_HOST_ID, message: "not back" })),
  );
  return { steers, following: followingSessions(current, { reattachMs: 20, callMs: 20 }) };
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
