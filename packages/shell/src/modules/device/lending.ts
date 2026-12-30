import type { KeyObject } from "node:crypto";
import {
  DEVICE_PROTOCOL_VERSION,
  type DeviceCapability,
  type DeviceHello,
  type DeviceId,
  type HostedDiscovery,
} from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import { deviceConnectUrl, deviceDialHeaders, layerWebSocketWithHeaders } from "./dial.ts";
import {
  type DeviceGate,
  type DeviceGateOptions,
  type GateFolder,
  makeDeviceGate,
} from "./gate.ts";
import type { AppHost, GateApp } from "./app-use.ts";
import type { AllowedBeforehand } from "./beforehand.ts";
import type { GrantLedger } from "./grants.ts";
import type { TokenKeeper } from "./hosted.ts";
import type { AskLimits } from "./limits.ts";
import { sentDeviceName } from "./device-name.ts";
import { type DeviceServeEnd, serveDevice } from "./serve.ts";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * Lending this machine to one hosted server's workspaces: one connection per lent workspace,
 * dialled with a fresh token and fresh headers each time, served through its own gate, and
 * closed by the device itself: when the person is away (unless they allowed a folder of the
 * workspace beforehand for that) or stops lending, when the server is
 * paused, when the sign-in ends, and at the token's expiry unless it was renewed before.
 */

/** A workspace lent now: its folders, and what lending to it allows. */
export interface LentWorkspace {
  readonly id: string;
  readonly folders: ReadonlyMap<string, GateFolder>;
  /** What both the person and the organisation allow: `exec` is left out when either says read. */
  readonly capabilities: ReadonlyArray<DeviceCapability>;
  /** The apps lent to it; none where the organisation allows only reading. */
  readonly apps?: ReadonlyMap<string, GateApp>;
}

/** After the refusals settle, how long they get to reach the server before the hang-up. */
export const LENDING_HANG_UP_GRACE_MS = 100;
/** The longest a hang-up waits for them. */
export const LENDING_HANG_UP_MOST_MS = 1_000;
/** How long a dial may take to open. */
export const LENDING_OPEN_MS = 15_000;
/**
 * Waits between dials, doubling from the first to the most while they fail. Each is drawn from
 * one to two times that, and never above the most: a server that ends every connection at once,
 * as a release does, isn't dialled by every device at once.
 */
export const LENDING_RETRY_FIRST_MS = 1_000;
export const LENDING_RETRY_MOST_MS = 60_000;

export type Connect = (
  url: URL,
  headers: Readonly<Record<string, string>>,
) => Effect.Effect<Socket.Socket>;

/** The default dial: a WebSocket that sends its handshake headers. */
export const connectWebSocket: Connect = (url, headers) =>
  Socket.makeWebSocket(url.href, { headers, openTimeout: LENDING_OPEN_MS }).pipe(
    Effect.provide(layerWebSocketWithHeaders),
  );

export interface ServerLendingOptions extends Pick<
  DeviceGateOptions,
  "ask" | "environment" | "log" | "personId"
> {
  readonly origin: string;
  readonly discovery: HostedDiscovery;
  readonly key: KeyObject;
  readonly deviceId: DeviceId;
  readonly platform: DeviceHello["platform"];
  readonly keeper: TokenKeeper;
  readonly grants: GrantLedger;
  readonly limits: AskLimits;
  /** What drives a lent app. Left out, none is offered. */
  readonly appHost?: AppHost | undefined;
  /** The workspaces lent to this server now. */
  readonly workspaces: () => ReadonlyArray<LentWorkspace>;
  /** Lending is on, the screen unlocked and the person at the machine. */
  readonly present: () => boolean;
  /** As `present`, however long since the person touched the machine. `present` when left out. */
  readonly unlocked?: () => boolean;
  /** Lending is on and the machine awake, whoever is there. Left out, `unlocked` tells. */
  readonly awake?: () => boolean;
  /** What the person allowed beforehand, for when they are away. Left out, nothing. */
  readonly beforehand?: AllowedBeforehand | undefined;
  /** What this computer is called. */
  readonly machineName?: string | undefined;
  /** `HostedDeviceOptions.asksInPages`. */
  readonly asksInPages?: boolean | undefined;
  /** The wall clock, for what the server reads. */
  readonly now: () => number;
  /**
   * A clock that only goes forward, for when tokens end: the same clock as the keeper's `now`,
   * since a token's `expiresAt` is read by it.
   */
  readonly elapsed: () => number;
  readonly connect?: Connect;
  /** How each connection went, for the lending mark and the activity window. */
  readonly onConnection?: (workspace: string, state: "connected" | "closed") => void;
  readonly retryFirstMs?: number;
  /** From 0 up to 1, for how far a wait is drawn out. `Math.random` when left out. */
  readonly random?: () => number;
}

export interface ServerLending {
  /**
   * Starts a connection for each workspace lent now, ends the others, and makes anew one that told
   * the server of other folders, apps or limits than there are now. Call on any change.
   */
  readonly sync: () => void;
  /**
   * Dials a workspace again at once if it is waiting to, and waits briefly between the dials
   * after it: the person is looking at the workspace, so one that was asleep is starting.
   */
  readonly dialSoon: (workspace: string) => void;
  /**
   * Ends every connection, with what was waiting on the person refused for `why`. "paused" when
   * the server was paused; "away" for everything else.
   */
  readonly stop: (why: "away" | "paused") => Promise<void>;
  /** The workspaces with a connection under way, dialling or connected. */
  readonly running: () => ReadonlyArray<string>;
}

interface Running {
  gate?: DeviceGate | undefined;
  fiber?: Fiber.Fiber<void> | undefined;
  closing?: boolean;
  helloSent?: string | undefined;
  nextWaitMs: number;
  dialsAgain?: Deferred.Deferred<void> | undefined;
}

/**
 * Lending to one server, for as long as the scope it is made in: closing that scope, as signing
 * out or quitting does, ends every connection.
 */
export const makeServerLending = (
  options: ServerLendingOptions,
): Effect.Effect<ServerLending, never, Scope.Scope> =>
  Effect.gen(function* () {
    const fibers = yield* FiberMap.make<string>();
    const runIn = yield* FiberMap.runtime(fibers)<never>();
    const running = new Map<string, Running>();
    let over = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        over = true;
        running.clear();
      }),
    );
    const connect = options.connect ?? connectWebSocket;
    const first = options.retryFirstMs ?? LENDING_RETRY_FIRST_MS;
    const random = options.random ?? Math.random;

    const unlocked = options.unlocked ?? options.present;
    const awake = options.awake ?? unlocked;
    const usingAnApp = () => [...running.values()].some(({ gate }) => gate?.usingAnApp() === true);
    const mayLend = (id: string) =>
      (options.present() ||
        (unlocked() && usingAnApp()) ||
        (awake() && options.beforehand?.any(id) === true)) &&
      !options.limits.paused() &&
      !options.keeper.signedOut();

    const lentNow = (id: string) => options.workspaces().find((workspace) => workspace.id === id);

    const { appHost } = options;
    const name = sentDeviceName(options.machineName);

    const helloOf = (id: string): DeviceHello => {
      const workspace = lentNow(id);
      const apps = [...(workspace?.apps ?? new Map<string, GateApp>()).entries()];
      return {
        protocol: DEVICE_PROTOCOL_VERSION,
        deviceId: options.deviceId,
        platform: options.platform,
        capabilities: [...(workspace?.capabilities ?? [])],
        folders: [...(workspace?.folders ?? new Map<string, GateFolder>()).entries()].map(
          ([folderId, folder]) => ({ id: folderId, label: folder.label }),
        ),
        ...(apps.length === 0
          ? {}
          : { apps: apps.map(([appId, { label }]) => ({ id: appId, label })), appTasks: true }),
        ...(options.beforehand === undefined ? {} : { standing: true }),
        anyThread: true,
        ...(options.asksInPages === true ? { asks: true } : {}),
        waits: true,
        ...(name === undefined ? {} : { name }),
      };
    };

    const once = (id: string, entry: Running) =>
      Effect.gen(function* () {
        const held = yield* Effect.promise(() => options.keeper.fresh("device:connect"));
        if (!held.ok) return held.signedOut === true ? "signed-out" : "failed";
        let deadline = held.token.expiresAt;
        const url = deviceConnectUrl(options.discovery.device_connect, id);
        const headers = deviceDialHeaders(options.key, {
          origin: options.origin,
          url,
          workspace: id,
          subject: options.keeper.subject,
          deviceId: options.deviceId,
          accessToken: held.token.accessToken,
          now: options.now(),
        });
        const socket = yield* connect(url, headers);
        const lentHere = () =>
          awake() &&
          !options.keeper.signedOut() &&
          entry.closing !== true &&
          lentNow(id) !== undefined;
        const lendingHere = () => unlocked() && lentHere();
        const gate = makeDeviceGate({
          origin: options.origin,
          workspace: id,
          personId: options.personId,
          folders: () => lentNow(id)?.folders ?? new Map<string, GateFolder>(),
          ...(appHost === undefined
            ? {}
            : {
                apps: {
                  host: appHost,
                  over: () => lendAgain(),
                  lent: () =>
                    (lendingHere() ? lentNow(id)?.apps : undefined) ?? new Map<string, GateApp>(),
                },
              }),
          capabilities: () => (lentHere() ? (lentNow(id)?.capabilities ?? []) : []),
          present: () => options.present() && lentHere(),
          unlocked: lendingHere,
          awake: lentHere,
          ...(options.beforehand === undefined ? {} : { beforehand: options.beforehand }),
          grants: options.grants,
          limits: options.limits,
          ask: options.ask,
          environment: options.environment,
          log: options.log,
          now: options.now,
        });
        entry.gate = gate;
        const hello = (): DeviceHello => {
          const said = helloOf(id);
          entry.helloSent = JSON.stringify(said);
          return said;
        };
        const expiry = Effect.gen(function* () {
          for (;;) {
            const left = deadline - options.elapsed();
            if (left <= 0) return "expired" as const;
            yield* Effect.sleep(Math.min(left, 1_000));
          }
        });
        let opened = false;
        const served = serveDevice(
          socket,
          {
            hello,
            gate,
            token: async () => {
              const renewed = await options.keeper.fresh("device:connect");
              if (!renewed.ok) return undefined;
              deadline = renewed.token.expiresAt;
              return renewed.token.accessToken;
            },
          },
          {
            onOpen: () => {
              opened = true;
              options.onConnection?.(id, "connected");
            },
          },
        ).pipe(
          Effect.onExit(() =>
            Effect.sync(() => {
              if (opened) options.onConnection?.(id, "closed");
            }),
          ),
        );
        const started = options.elapsed();
        const end: DeviceServeEnd | "expired" = yield* Effect.raceFirst(served, expiry);
        entry.gate = undefined;
        entry.helloSent = undefined;
        if (end === "no-token" && options.keeper.signedOut()) return "signed-out";
        return options.elapsed() - started > LENDING_RETRY_MOST_MS ? "lasted" : "failed";
      }).pipe(Effect.scoped);

    const loop = (id: string, entry: Running) =>
      Effect.gen(function* () {
        for (;;) {
          if (!mayLend(id) || lentNow(id) === undefined) return;
          const end = yield* once(id, entry).pipe(
            Effect.catchCause(() => Effect.succeed("failed" as const)),
          );
          if (end === "signed-out") return;
          if (end === "lasted") entry.nextWaitMs = first;
          const least = entry.nextWaitMs;
          entry.nextWaitMs = Math.min(least * 2, LENDING_RETRY_MOST_MS);
          const wait = Math.min(least * (1 + random()), LENDING_RETRY_MOST_MS);
          const dialsAgain = Deferred.makeUnsafe<void>();
          entry.dialsAgain = dialsAgain;
          yield* Effect.raceFirst(Effect.sleep(wait), Deferred.await(dialsAgain));
          entry.dialsAgain = undefined;
        }
      });

    const end = async (id: string, why: "away" | "paused") => {
      const entry = running.get(id);
      if (entry === undefined || entry.closing === true) return;
      entry.closing = true;
      const gate = entry.gate;
      if (gate !== undefined) {
        gate.stopAll(why);
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          gate.idle().then(() => sleep(LENDING_HANG_UP_GRACE_MS)),
          new Promise((later) => {
            timer = setTimeout(later, LENDING_HANG_UP_MOST_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      if (entry.fiber !== undefined) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          Effect.runPromise(Fiber.interrupt(entry.fiber)),
          new Promise((later) => {
            timer = setTimeout(later, LENDING_HANG_UP_MOST_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      if (running.get(id) === entry) running.delete(id);
      lendAgain();
    };

    let stopped = false;

    const lendAgain = () => {
      if (over || stopped) return;
      if (!options.present()) options.grants.withdraw({ origin: options.origin });
      const lent = new Set(
        options
          .workspaces()
          .map((workspace) => workspace.id)
          .filter(mayLend),
      );
      if (!options.present())
        for (const id of lent) running.get(id)?.gate?.stepAway({ appsGoOn: unlocked() });
      for (const id of running.keys())
        if (!lent.has(id))
          void end(id, options.limits.paused() ? "paused" : "away").catch(() => undefined);
      for (const id of lent) {
        const said = running.get(id)?.helloSent;
        if (said !== undefined && said !== JSON.stringify(helloOf(id)))
          void end(id, "away").catch(() => undefined);
        if (running.has(id)) continue;
        const entry: Running = { nextWaitMs: first };
        running.set(id, entry);
        entry.fiber = runIn(
          id,
          loop(id, entry).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (running.get(id) === entry && entry.closing !== true) running.delete(id);
              }),
            ),
          ),
        );
      }
    };

    return {
      sync: () => {
        stopped = false;
        lendAgain();
      },
      dialSoon: (id) => {
        const entry = running.get(id);
        if (entry === undefined) return;
        entry.nextWaitMs = first;
        if (entry.dialsAgain !== undefined)
          Effect.runSync(Deferred.succeed(entry.dialsAgain, undefined));
      },
      stop: async (why) => {
        stopped = true;
        if (why === "away") options.grants.withdraw({ origin: options.origin });
        await Promise.all([...running.keys()].map((id) => end(id, why)));
      },
      running: () =>
        [...running.entries()].filter(([, entry]) => entry.closing !== true).map(([id]) => id),
    } satisfies ServerLending;
  });
