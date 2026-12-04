import type { KeyObject } from "node:crypto";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { RELAY_STOPPING_CLOSE_CODE } from "@gram/contracts/host";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import { Socket } from "../platform/unstable.ts";
import { HOST_CONNECT_PATH, signedConnectHeaders } from "./machine-keys.ts";
import { HOST_PING_EVERY_MS, HOST_PINGS_MISSED, type HostService, serveHost } from "./protocol.ts";
import { socketEndText, watchedSocket } from "./socket-end.ts";

const RETRY_FIRST_MS = 2_000;
const RETRY_UNSERVED_FIRST_MS = 250;
const RETRY_MOST_MS = 30_000;
const JOIN_POLL_MS = 1_000;
const STEADY_MS = 60_000;
/**
 * How long a dial may go with nothing from the main Gram before it counts as gone: the main Gram's
 * RPC client pings every five seconds (`connectHost`), so this is four pings missed, as long as the
 * main Gram waits on a silent host. A link that broke without a word (the main Gram's tailnet went
 * down, a sleep, a NAT forgot it) never fails a read, and its socket would wait on it for good, the
 * host never dialling again.
 */
export const READ_IDLE_MS = HOST_PING_EVERY_MS * HOST_PINGS_MISSED;

export interface DialOptions {
  /** The main Gram's origin, which every dial is signed for. */
  readonly origin: string;
  readonly hostId: string;
  readonly key: KeyObject;
  /** Where to dial; the origin's `wss:` connect address unless a test says otherwise. */
  readonly url?: string;
  readonly now?: () => number;
  /**
   * Whether this machine is still joined as it was when the host started. Once it isn't
   * (`gram-host leave`, even with the host running in a terminal of its own), the dial ends and
   * `dialForever` stops: it never dials a Gram the machine left. Always, when left out.
   */
  readonly joined?: () => boolean;
  /**
   * A token whoever launched this host gave it, sent with every dial as `x-gram-host-dial-token`
   * beside the signed headers: an embedder whose own endpoint takes the dial reads it to tell which
   * of the hosts it launched is dialling. Asked afresh for each dial, so a token that is rotated in
   * place is sent as it is now. None, or none given: no such header.
   */
  readonly dialToken?: () => string | undefined;
}

/** The header a dial carries its launcher's token in (`DialOptions.dialToken`). */
export const HOST_DIAL_TOKEN_HEADER = "x-gram-host-dial-token";

export const connectUrl = (origin: string) =>
  `${origin.replace(/^https:/, "wss:").replace(/^http:/, "ws:")}${HOST_CONNECT_PATH}`;

interface DialEnd {
  readonly why: string;
  readonly relayStopping: boolean;
}

const dialEnding = <R>(
  options: DialOptions,
  service: Effect.Effect<HostService, never, Scope.Scope | R>,
  served: Effect.Effect<void> = Effect.void,
  idleMs: number = READ_IDLE_MS,
): Effect.Effect<DialEnd, never, R> =>
  Effect.gen(function* () {
    const now = options.now ?? Date.now;
    const ended = yield* Deferred.make<void>();
    let why: string | undefined;
    let socketEnded = false;
    let relayStopping = false;
    let heard = now();
    let messages = 0;
    const received = Effect.suspend(() => {
      heard = now();
      messages += 1;
      return messages > 1 ? served : Effect.void;
    });
    const joined = options.joined ?? (() => true);
    yield* Effect.suspend(() => {
      if (!joined()) {
        why ??= "this machine left its Gram";
        return Deferred.succeed(ended, undefined);
      }
      if (now() - heard < idleMs) return Effect.void;
      const silentSeconds = Math.round((now() - heard) / 1000);
      why ??= `nothing from the main Gram for ${silentSeconds} seconds`;
      return Effect.logWarning(
        "gram-host: nothing from the main Gram for too long; dialling again",
      ).pipe(
        Effect.annotateLogs({ silentSeconds }),
        Effect.andThen(Deferred.succeed(ended, undefined)),
      );
    }).pipe(
      Effect.repeat(Schedule.spaced(Duration.millis(Math.max(10, Math.floor(idleMs / 4))))),
      Effect.forkScoped,
    );
    const dialToken = options.dialToken?.();
    const socket = yield* Socket.makeWebSocket(options.url ?? connectUrl(options.origin), {
      headers: {
        ...signedConnectHeaders(options.key, options.origin, options.hostId, now()),
        ...(dialToken === undefined || dialToken === ""
          ? {}
          : { [HOST_DIAL_TOKEN_HEADER]: dialToken }),
      },
      openTimeout: "15 seconds",
    });
    const host = yield* service;
    yield* Effect.raceFirst(
      serveHost(
        watchedSocket(
          socket,
          (error) =>
            Effect.andThen(
              Effect.sync(() => {
                socketEnded = true;
                relayStopping ||=
                  messages > 1 &&
                  error.reason._tag === "SocketCloseError" &&
                  error.reason.code === RELAY_STOPPING_CLOSE_CODE;
                why ??= socketEndText(error);
              }),
              Deferred.succeed(ended, undefined),
            ),
          received,
        ),
        host,
        {
          socketEnded: () => socketEnded,
          closeFirst: Effect.flatMap(socket.writer, (writer) =>
            writer.write(new Socket.CloseEvent(1000, "The host is stopping.")),
          ).pipe(Effect.ignore, Effect.scoped),
        },
      ),
      Deferred.await(ended),
    );
    return { why: why ?? "the main Gram ended the connection", relayStopping };
  }).pipe(Effect.scoped, Effect.provide(NodeWS.layerWebSocketConstructor));

/**
 * One dial: a WebSocket to the main Gram, signed afresh, serving the host until the socket closes,
 * the dial is refused, or the main Gram has said nothing for `idleMs`. What `service` builds in the dial's scope ends with it; `dialForever`
 * hands it one it keeps across dials. It comes back with why it ended, in a few words for the log.
 */
export const dialOnce = <R>(
  options: DialOptions,
  service: Effect.Effect<HostService, never, Scope.Scope | R>,
  served: Effect.Effect<void> = Effect.void,
  idleMs: number = READ_IDLE_MS,
): Effect.Effect<string, never, R> =>
  Effect.map(dialEnding(options, service, served, idleMs), (end) => end.why);

/**
 * How long the host keeps its sessions and terminals with no connection to the main Gram: a blip
 * or a redial picks them up where they were; past it they end, as the main Gram has given them up
 * (it waits `REATTACH_WITHIN_MS`, less than this).
 */
export const DETACHED_GRACE_MS = 3 * 60_000;

/**
 * Dials the main Gram for as long as the machine stays joined: each time a connection ends or a dial is refused (the machine
 * isn't confirmed yet, the main Gram is closed, the tailnet is down) the host waits and dials
 * again, longer each time up to half a minute; a dial that got through and that its relay server
 * closed as it stopped (`RELAY_STOPPING_CLOSE_CODE`) is made again at once, the wait back to its
 * first. What it serves is built once and kept across dials,
 * so a session keeps running through a dropped connection and the next one picks it up; only
 * `DETACHED_GRACE_MS` without a dial getting through ends it, checked between dials so a dial
 * never serves what was ended under it.
 */
export const dialForever = <R>(
  options: DialOptions,
  service: Effect.Effect<HostService, never, Scope.Scope | R>,
  timing: {
    readonly detachedMs?: number;
    readonly retryFirstMs?: number;
    readonly retryUnservedFirstMs?: number;
    readonly idleMs?: number;
    readonly joinPollMs?: number;
  } = {},
): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const now = options.now ?? Date.now;
    const joined = options.joined ?? (() => true);
    const detachedMs = timing.detachedMs ?? DETACHED_GRACE_MS;
    const retryFirstMs = timing.retryFirstMs ?? RETRY_FIRST_MS;
    let kept: { readonly host: HostService; readonly scope: Scope.Closeable } | undefined;
    const keptService = Effect.gen(function* () {
      if (kept !== undefined) return kept.host;
      const scope = yield* Scope.make();
      const host = yield* service.pipe(Scope.provide(scope));
      kept = { host, scope };
      return host;
    });
    const release = Effect.suspend(() => {
      const ending = kept;
      kept = undefined;
      return ending === undefined ? Effect.void : Scope.close(ending.scope, Exit.void);
    });
    yield* Effect.addFinalizer(() => release);
    let detachedSince: number | undefined;
    let servedOnce = false;
    const served = Effect.sync(() => {
      detachedSince = undefined;
      servedOnce = true;
    });
    const joinPollMs = timing.joinPollMs ?? JOIN_POLL_MS;
    const untilLeft = (): Effect.Effect<void> =>
      Effect.suspend(() =>
        joined() ? Effect.sleep(joinPollMs).pipe(Effect.andThen(untilLeft())) : Effect.void,
      );
    let wait = Math.min(timing.retryUnservedFirstMs ?? RETRY_UNSERVED_FIRST_MS, retryFirstMs);
    while (true) {
      if (!joined()) {
        yield* Effect.logWarning("gram-host: this machine left its Gram; the host stops dialling");
        yield* release;
        return;
      }
      if (
        kept !== undefined &&
        detachedSince !== undefined &&
        now() - detachedSince >= detachedMs
      ) {
        yield* Effect.logWarning("gram-host: no connection for too long; its sessions end");
        yield* release;
        detachedSince = undefined;
      }
      const started = now();
      const { why, relayStopping } = yield* dialEnding(options, keptService, served, timing.idleMs);
      detachedSince ??= now();
      if (!joined()) continue;
      if (relayStopping) {
        wait = retryFirstMs;
        yield* Effect.logInfo("gram-host: the relay server is stopping; dialling again now").pipe(
          Effect.annotateLogs({ why }),
        );
        continue;
      }
      if (servedOnce) wait = Math.max(wait, retryFirstMs);
      if (now() - started >= STEADY_MS) wait = retryFirstMs;
      yield* Effect.logInfo("gram-host: not connected; dialling again").pipe(
        Effect.annotateLogs({ inSeconds: Math.round(wait / 100) / 10, why }),
      );
      yield* Effect.raceFirst(Effect.sleep(wait), untilLeft());
      wait = Math.min(wait * 2, RETRY_MOST_MS);
    }
  }).pipe(Effect.scoped);
