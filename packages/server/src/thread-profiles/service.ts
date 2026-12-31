import { Proc } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../config.ts";
import { EventSink } from "../embedding/event-sink.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { Orchestration } from "../orchestration/service.ts";
import { HOST_RESTORE_MS } from "../host/budgets.ts";
import { WorkerHosts } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { makeThreadCreator } from "../runtime/create-in-checkout.ts";
import { CheckoutService } from "../runtime/hooks.ts";
import { ThreadRuntimes } from "../runtime/thread-runtimes.ts";
import { ObjectStore } from "../embedding/object-store.ts";
import { makeLostContinuation } from "./continue-lost.ts";
import { makeProfileRepositories } from "./repositories.ts";
import { makeProfileStarter, type ProfileStarter } from "./start.ts";

const WAITS_LOOK = "15 seconds";

/**
 * A starter over the services in scope. The machines are absent in runtime-only test layers,
 * where none is joined, and git is absent where there is none to clone with.
 */
export const profileStarterHere = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const checkouts = yield* CheckoutService;
  const config = yield* ServerConfig;
  const hosts = Option.getOrUndefined(yield* Effect.serviceOption(WorkerHosts));
  const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
  const proc = Option.getOrUndefined(yield* Effect.serviceOption(Proc));
  const orchestration = Option.getOrUndefined(yield* Effect.serviceOption(Orchestration));
  const sink = Option.getOrUndefined(yield* Effect.serviceOption(EventSink));
  const creator = makeThreadCreator({ store, checkouts, runtimes });
  return makeProfileStarter({
    keep: (yield* ObjectStore).keep,
    store,
    runtimes,
    dataDir: config.dataDir,
    hosts,
    orchestration,
    lostTurn: makeLostContinuation(config, store, runtimes, sink),
    ...(remote === undefined
      ? {}
      : {
          machines: { get: (id) => remote.machines.get(id) ?? remote.machines.awayOf(id) },
          putBack: (to, request) =>
            remote.connection(to).pipe(
              Effect.flatMap(({ stop }) =>
                stop.restore === undefined
                  ? Effect.fail({ message: "it doesn't put saved work back; update its host." })
                  : stop.restore(request).pipe(
                      Effect.timeoutOrElse({
                        duration: HOST_RESTORE_MS,
                        orElse: () => Effect.fail({ message: "it didn't answer." }),
                      }),
                    ),
              ),
            ),
        }),
    repositories:
      proc === undefined
        ? undefined
        : makeProfileRepositories({
            proc,
            dataDir: config.dataDir,
            ensureProject: store.ensureProject,
            prepare: creator.prepare,
            discard: checkouts.discard,
          }),
  });
});

export class ProfileStarters extends Context.Service<ProfileStarters, ProfileStarter>()(
  "@gram/server/ProfileStarters",
) {
  static readonly layer: Layer.Layer<
    ProfileStarters,
    never,
    ThreadStore | ThreadRuntimes | CheckoutService | ServerConfig
  > = Layer.effect(
    ProfileStarters,
    Effect.gen(function* () {
      const starter = yield* profileStarterHere;
      yield* Effect.forkScoped(
        starter.expireWaits.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("couldn't look for threads whose machine never came").pipe(
              Effect.annotateLogs({ cause: Cause.pretty(cause) }),
            ),
          ),
          Effect.andThen(Effect.sleep(WAITS_LOOK)),
          Effect.forever,
        ),
      );
      return starter;
    }),
  );
}

/** The server's starter where it has one, else one of its own (a test layer of the handlers). */
export const profileStarter = Effect.flatMap(Effect.serviceOption(ProfileStarters), (found) =>
  Option.isSome(found) ? Effect.succeed(found.value) : profileStarterHere,
);
