import { WebSocket } from "@effect/platform-node/NodeWS";
import * as Predicate from "effect/Predicate";
import { Duplex } from "node:stream";

const WINDOW_PING = '{"_tag":"Ping"}';
const SIGNS_OF_LIFE: ReadonlySet<unknown> = new Set(
  [WINDOW_PING, '{"_tag":"Pong"}'].flatMap((sign) => [sign, `${sign}\n`]),
);

const KIND =
  /^\{"_tag":"([A-Za-z]{1,40})"(?:,"requestId":"?[\w-]{1,80}"?,"values":\[\{"type":"([A-Za-z.]{1,60})")?/;

/** What a frame is, from the names it starts with: never anything it holds. */
export const frameKind = (data: unknown): string => {
  if (typeof data !== "string") return "bytes";
  const [, tag, event] = KIND.exec(data.slice(0, 300)) ?? [];
  if (tag === undefined) return "other";
  return event === undefined ? tag : `${tag} ${event}`;
};

const sizeOf = (data: unknown): number => {
  if (typeof data === "string") return Buffer.byteLength(data);
  return ArrayBuffer.isView(data) || data instanceof ArrayBuffer ? data.byteLength : 0;
};

const WS_CONNECTION_FIELD = "_socket";
const connectionOf = (socket: object): Duplex | undefined =>
  Predicate.hasProperty(socket, WS_CONNECTION_FIELD) &&
  socket[WS_CONNECTION_FIELD] instanceof Duplex
    ? socket[WS_CONNECTION_FIELD]
    : undefined;

const OPEN_QUESTIONS_MOST = 32;

/** What a window's connection had come to as it closed. Sizes are from before compression. */
export interface ClosedWindow {
  readonly code: number;
  readonly openMs: number;
  /** Since the window's own ping last came. */
  readonly heardMs: number;
  /** The longest this server went without one: the link stood still, or the server itself did. */
  readonly longestUnheardMs: number;
  /**
   * Since the last question its browser answered was asked: all sent before that had arrived. Not
   * since the answer was read, which after a standstill says how late the server was reading.
   */
  readonly answeredMs: number;
  /** Sent since that question: some of it, all or none may have arrived. */
  readonly unansweredBytes: number;
  /** The largest frame of those. */
  readonly largestUnansweredBytes: number;
  readonly largestUnansweredKind: string;
  /** Still in this process. None says nothing of what waits in the system or on the way. */
  readonly unsentBytes: number;
}

/**
 * The server's end of a WebSocket. A sign of life goes out at once and uncompressed, past any frame
 * still being compressed. With each one a window gets a ping of the protocol's own, which its
 * browser answers and not the page, so `closed` can tell what is known to have arrived.
 */
export const windowSocket = (
  closed: (window: ClosedWindow) => void,
  now: () => number = () => performance.now(),
): typeof WebSocket =>
  class WindowSocket extends WebSocket {
    private readonly openedAt = now();
    private heardAt: number | undefined;
    private answeredAt = this.openedAt;
    private sentBytes = 0;
    private answeredBytes = 0;
    private longestUnheardMs = 0;
    private questions = 0;
    private open: Array<{ readonly id: string; readonly bytes: number; readonly at: number }> = [];
    /** Unanswered frames, each smaller than the one before it: the first is the largest. */
    private largest: Array<{
      readonly end: number;
      readonly bytes: number;
      readonly kind: string;
    }> = [];

    readonly following = this.on("message", (data) => {
      if (!Buffer.isBuffer(data) || data.length !== WINDOW_PING.length) return;
      if (data.toString() !== WINDOW_PING || this.readyState !== WebSocket.OPEN) return;
      const at = now();
      this.longestUnheardMs = Math.max(this.longestUnheardMs, at - (this.heardAt ?? this.openedAt));
      this.heardAt = at;
      if (this.open.length >= OPEN_QUESTIONS_MOST) return;
      const id = String(++this.questions);
      this.open.push({ id, bytes: this.sentBytes, at });
      this.ping(id);
    })
      .on("pong", (asked) => {
        const which = this.open.findIndex(({ id }) => id === asked.toString());
        const question = this.open[which];
        if (question === undefined) return;
        this.open.splice(0, which + 1);
        this.answeredAt = question.at;
        this.answeredBytes = question.bytes;
        while ((this.largest[0]?.end ?? Infinity) <= this.answeredBytes) this.largest.shift();
      })
      .once("close", (code) => {
        if (this.heardAt === undefined) return;
        const at = now();
        closed({
          code,
          openMs: Math.round(at - this.openedAt),
          heardMs: Math.round(at - this.heardAt),
          longestUnheardMs: Math.round(Math.max(this.longestUnheardMs, at - this.heardAt)),
          answeredMs: Math.round(at - this.answeredAt),
          unansweredBytes: this.sentBytes - this.answeredBytes,
          largestUnansweredBytes: this.largest[0]?.bytes ?? 0,
          largestUnansweredKind: this.largest[0]?.kind ?? "none",
          unsentBytes: this.bufferedAmount,
        });
      });

    override send(data: Parameters<WebSocket["send"]>[0]): void {
      const connection = connectionOf(this);
      if (
        SIGNS_OF_LIFE.has(data) &&
        connection !== undefined &&
        this.readyState === WebSocket.OPEN
      ) {
        const sign = Buffer.from(String(data));
        connection.write(Buffer.concat([Buffer.from([0x81, sign.length]), sign]));
        return;
      }
      const bytes = sizeOf(data);
      this.sentBytes += bytes;
      while ((this.largest.at(-1)?.bytes ?? Infinity) <= bytes) this.largest.pop();
      this.largest.push({ end: this.sentBytes, bytes, kind: frameKind(data) });
      super.send(data);
    }
  };
