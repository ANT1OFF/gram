import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { KeptBeside } from "../persistence/kept-beside-port.ts";
import { KeptState, keptStateLayer } from "../persistence/kept-store.ts";

const stopWithoutStore = (reason: string): void => {
  process.stderr.write(`The store no longer takes this server's writes, so it stops: ${reason}\n`);
  process.exit(1);
};

/**
 * The server's state, taken from its store. It goes under every other layer: each part of the
 * server reads the data folder's files as it is made.
 */
export const KeptStateLive = keptStateLayer(stopWithoutStore);

/** Where the event sink keeps its outbox. */
export const KeptBesideLive = Layer.effect(
  KeptBeside,
  Effect.map(KeptState, (kept) => kept?.beside),
);

/** The kept state, with the machines this server dials told which holder of it this one is. */
export const keptStateHere = Effect.gen(function* () {
  const kept = yield* KeptState;
  if (kept !== undefined)
    Option.map(yield* Effect.serviceOption(RemoteHosts), (hosts) =>
      hosts.epochFrom(() => kept.epoch),
    );
  return kept;
});
