import { join } from "node:path";
import {
  GramRpcs,
  type Diagnostics,
  type ServerEvent,
  type ServerHandshake,
  type ThreadStatus,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { sharedRead } from "../../persistence/shared-read.ts";
import { ServerConfig } from "../../config.ts";
import { ActingPerson, personKey } from "../../embedding/person.ts";
import { EventHub } from "../../events/event-hub.ts";
import { threadsInParts } from "../../events/threads-in-parts.ts";
import { publishMachineStates, sendQueuedOnJoin } from "../../host/machine-events.ts";
import { RemoteHosts } from "../../host/remote-hosts.ts";
import { logFileName } from "../../logging/daily-file.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ServerLog, type ServerLogShape } from "../../logging/service.ts";
import { openExternal } from "../../ports/open-external.ts";
import { PanePort } from "../../browser/pane-port.ts";
import { ThreadPorts, type ThreadPortsShape } from "../../ports/service.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import { UsageLimitReadings } from "../../usage/limit-readings.ts";
import { CompanionReach, companionEvents } from "../companion-reach.ts";
import type { Handlers } from "./common.ts";
import { keybindingsFor } from "./keybindings.ts";
import { summaryAsShown } from "./thread-summary.ts";

const LIVE_STATUSES: ReadonlySet<ThreadStatus> = new Set([
  "starting",
  "idle",
  "running",
  "needsApproval",
  "needsInput",
]);

/** The version reported when the server runs outside the desktop shell. */
export const DEV_VERSION = "0.0.0-dev";

/** The `app.diagnostics` result, shared with the diagnostics report. */
export const makeDiagnostics = ({
  runtimes,
  config,
  log,
  ports,
  serverBrowser,
}: {
  readonly runtimes: ThreadRuntimes["Service"];
  readonly config: ServerConfig["Service"];
  readonly log: ServerLogShape;
  /** Counts threads whose terminal runs a command as working; without it, `working` is left out. */
  readonly ports?: Pick<ThreadPortsShape, "busyTerminalsNow">;
  /** Whether agents browse in a browser this server runs for itself. */
  readonly serverBrowser?: boolean;
}): Effect.Effect<Diagnostics> =>
  Effect.gen(function* () {
    const threads = yield* runtimes.snapshot;
    const terminals = ports === undefined ? undefined : yield* ports.busyTerminalsNow;
    const working =
      terminals === undefined
        ? undefined
        : new Set([...(yield* runtimes.working), ...terminals]).size;
    const versions: Record<string, string> = {};
    for (const [name, version] of Object.entries(process.versions)) {
      if (typeof version === "string") versions[name] = version;
    }
    return {
      version: config.appVersion ?? DEV_VERSION,
      platform: process.platform,
      arch: process.arch,
      versions,
      dataDir: config.dataDir,
      ...(log.logDir === undefined
        ? {}
        : { logFile: join(log.logDir, logFileName("server", new Date())) }),
      threads: {
        total: threads.length,
        live: threads.filter((t) => LIVE_STATUSES.has(t.status)).length,
        ...(working === undefined ? {} : { working }),
      },
      ...(config.fakeAgent ? { fakeAgent: true } : {}),
      ...(serverBrowser === true ? { serverBrowser: true } : {}),
    };
  });

/** `events.subscribe`, `app.diagnostics` and `app.openExternal`; `models.list` lives in `gateway.ts`. */
export const appHandlers = Effect.gen(function* () {
  const runtimes = yield* ThreadRuntimes;
  const hub = yield* EventHub;
  const config = yield* ServerConfig;
  const log = yield* ServerLog;
  const ports = yield* ThreadPorts;
  const store = yield* ThreadStore;
  const limits = yield* Effect.serviceOption(UsageLimitReadings);
  const machines = yield* Effect.serviceOption(RemoteHosts);
  const serverBrowser =
    Option.getOrUndefined(yield* Effect.serviceOption(PanePort))?.view !== undefined;
  if (Option.isSome(machines)) {
    yield* publishMachineStates(hub, machines.value);
    yield* sendQueuedOnJoin(runtimes, machines.value);
  }

  const asShown = yield* summaryAsShown;

  const snapshot = sharedRead(
    Effect.gen(function* () {
      const threads = yield* runtimes.snapshot.pipe(
        Effect.flatMap((all) => Effect.forEach(all, asShown)),
      );
      const events: Array<ServerEvent> = [{ type: "threads.snapshot", threads }];
      if (Option.isSome(machines))
        events.push({ type: "machines.snapshot", machines: machines.value.states() });
      if (Option.isSome(limits))
        events.push({ type: "usageLimits.snapshot", limits: yield* limits.value.current });
      return events;
    }),
  );

  const subscribed = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const acting = yield* ActingPerson;
        const person = personKey(acting);
        const reach = yield* Effect.serviceOption(CompanionReach);
        const sent = hub.serverEvents(snapshot, person);
        const events =
          acting === undefined
            ? sent
            : Stream.mapEffect(sent, (event) =>
                event.type === "keybindings.changed"
                  ? Effect.map(
                      keybindingsFor(store, person, event.keybindings),
                      (keybindings): ServerEvent => ({ ...event, keybindings }),
                    )
                  : Effect.succeed(event),
              );
        return Option.isNone(reach)
          ? events
          : events.pipe(Stream.mapEffect(companionEvents(reach.value)), Stream.flattenIterable);
      }),
    );

  const handshake: ServerHandshake = {
    version: config.appVersion ?? DEV_VERSION,
    ...(config.appBuild === undefined ? {} : { build: config.appBuild }),
    rpcs: [...GramRpcs.requests.keys()],
  };

  return {
    "app.handshake": () => Effect.succeed(handshake),
    "app.diagnostics": () => makeDiagnostics({ runtimes, config, log, ports, serverBrowser }),

    "app.openExternal": ({ url }) => openExternal(url, config.shellOpensLinks === true),

    "events.subscribe": subscribed,
    "events.subscribeInParts": (asked) => threadsInParts(subscribed(), asked?.held),
  } satisfies Partial<Handlers>;
});
