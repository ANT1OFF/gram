import { HostFailed } from "@gram/contracts/host";
import * as Effect from "effect/Effect";

const latestTold = new WeakMap<object, number>();

/** Serves the server that holds `epoch` on `host`, and refuses one a later server has replaced. */
export const takeEpoch = (host: object, epoch: number): Effect.Effect<void, HostFailed> =>
  Effect.suspend(() => {
    if (epoch < (latestTold.get(host) ?? 0))
      return Effect.fail(new HostFailed({ message: "A newer Gram has taken over here." }));
    latestTold.set(host, epoch);
    return Effect.void;
  });
