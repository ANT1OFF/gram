import { AFTER_SILENCE, silenceText } from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Socket from "effect/socket/Socket";

/**
 * Follows a window's sockets, so the dials after one dropped for silence can say what that one had
 * come to: whether the browser gave the page frames it never counted, or none. `address` is the one
 * to dial, and says it until a socket opens; `dropped` is called as one is given up.
 */
export const silenceReport = (url: string, now: () => number = () => performance.now()) => {
  let last = { openedAt: now(), deliveredAt: now(), countedAt: now(), unsent: () => 0 };
  let said: string | undefined;
  return {
    address: (): string =>
      said === undefined ? url : `${url}${url.includes("?") ? "&" : "?"}${AFTER_SILENCE}=${said}`,
    dropped: (): void => {
      const at = now();
      said = silenceText({
        deliveredMs: at - last.deliveredAt,
        countedMs: at - last.countedAt,
        unsentBytes: last.unsent(),
        openMs: at - last.openedAt,
      });
    },
    /** `socket` with each batch of frames the page reads from it counted. */
    counting: (socket: Socket.Socket): Socket.Socket => ({
      ...socket,
      reader: Effect.map(socket.reader, (reader) => ({
        ...reader,
        pull: Effect.tap(reader.pull, () =>
          Effect.sync(() => {
            last.countedAt = now();
          }),
        ),
      })),
    }),
    sockets: Layer.succeed(Socket.WebSocketConstructor)((address, protocols) => {
      const socket = new globalThis.WebSocket(
        address,
        typeof protocols === "string" || Array.isArray(protocols) ? protocols : undefined,
      );
      socket.addEventListener("open", () => {
        const at = now();
        const mine = {
          openedAt: at,
          deliveredAt: at,
          countedAt: at,
          unsent: () => socket.bufferedAmount,
        };
        last = mine;
        said = undefined;
        socket.addEventListener("message", () => {
          mine.deliveredAt = now();
        });
      });
      return socket;
    }),
  };
};
