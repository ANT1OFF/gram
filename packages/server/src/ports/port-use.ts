import type { HostId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { OnDemandHosts } from "../embedding/on-demand.ts";
import { callOutside } from "../embedding/outside.ts";
import type { PairedMachine } from "../host/paired-machines.ts";

/** How often, at most, a machine's use through its ports is told. */
export const USE_TOLD_EVERY_MS = 2 * 60_000;
const HEAD_BYTES = 16 * 1024;

const REQUEST_LINE = /^([A-Z]{3,10}) \S+ HTTP\/1\.[01]\r\n/;
const HTML_ACCEPTED = /\r\naccept:[^\r]*text\/html/i;
const WEBSOCKET_ASKED = /\r\nupgrade:\s*websocket/i;

/**
 * Whether what a caller sends into a port, from `bytes` on, is a person's doing. A page left open
 * polls, and a dev server's hot reload pings over its WebSocket, with nobody there: so of HTTP only
 * a page opened or something submitted is. Undefined for bytes that begin no request, which go on
 * as what came before them; a connection of another protocol is a person's from its first.
 */
export const personSends = (bytes: Uint8Array): boolean | undefined => {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, HEAD_BYTES));
  const text = head.toString("latin1");
  const method = REQUEST_LINE.exec(text)?.[1];
  if (method === undefined) return undefined;
  if (WEBSOCKET_ASKED.test(text)) return false;
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method) || HTML_ACCEPTED.test(text);
};

/** Reads one connection's frames, and says of each whether it is a person's doing (`personSends`). */
export const connectionUse = () => {
  let person = true;
  return (bytes: Uint8Array): boolean => (person = personSends(bytes) ?? person);
};

/** Runs `tell` for a machine in use, no sooner than `USE_TOLD_EVERY_MS` after its last. */
export const toldNowAndThen = (tell: (hostId: HostId) => Effect.Effect<void>) => {
  const told = new Map<HostId, number>();
  return (hostId: HostId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (now - (told.get(hostId) ?? -Infinity) < USE_TOLD_EVERY_MS) return;
      for (const [each, at] of told) if (now - at >= USE_TOLD_EVERY_MS) told.delete(each);
      told.set(hostId, now);
      yield* tell(hostId);
    });
};

/**
 * Tells the embedder's provider that a machine it started is in use through one of its ports
 * (`POST /hosts/use`, `{name}`), so that it isn't stopped as idle. A provider from before this
 * answers `404`, which is let be. Nothing is told of any other machine.
 */
export const tellUse = (
  hosts: OnDemandHosts,
  machine: Pick<PairedMachine, "name" | "onDemand" | "via"> | undefined,
): Effect.Effect<void> =>
  machine?.onDemand === undefined || machine.via !== undefined
    ? Effect.void
    : callOutside("host provider", hosts.provider, {
        method: "POST",
        path: "/hosts/use",
        json: { name: machine.name },
        accept: [404],
      }).pipe(
        Effect.flatMap((response) =>
          Effect.promise(() => response.body?.cancel().catch(() => {}) ?? Promise.resolve()),
        ),
        Effect.catch((error) =>
          Effect.logWarning("a machine's use through a port couldn't be told", error),
        ),
      );
