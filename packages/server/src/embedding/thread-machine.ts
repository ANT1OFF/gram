import { effectiveCheckout, hostOf, isLocalHost, ThreadId } from "@gram/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { mayReachThread, NOT_YOUR_MACHINE, ownersOf, RoutedFor } from "../host/ownership.ts";
import { preWakeOrOff } from "../host/pre-wake.ts";
import { RemoteHosts } from "../host/remote-hosts.ts";
import { MACHINE_FORGOTTEN, RESUME_STALLED } from "../host/worker-host.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { actorEventsOf } from "../rpc/actor-guard.ts";
import { SHARED_MACHINE } from "../rpc/handlers/terminal.ts";
import { answer, EmbedInbound, refusal } from "./inbound.ts";
import { ActingPerson } from "./person.ts";
import {
  machineHoldsUnreadable,
  NOT_READABLE,
  ONLY_READS,
  privacyOf,
  readableByOf,
  readerMay,
} from "./readable-by.ts";
import { personOf } from "./thread-messages.ts";

/** How long a machine is wanted for one ask. Whoever waits asks again, and it lapses when they stop. */
export const PERSON_WAIT_MS = 3 * 60_000;

export const NO_MACHINE = "This thread has no machine of its own.";
export const ASLEEP = "Only someone who may write in this thread can start its machine.";

/**
 * Starts a thread's machine for a person who will use its terminal or ports, and says how far it is.
 * Whoever may not open a terminal there may not start it either, and `start: false` only looks.
 */
export const ThreadMachineInboundLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const inbound = yield* EmbedInbound;
    const store = yield* ThreadStore;
    const preWake = yield* preWakeOrOff;
    const remote = Option.getOrUndefined(yield* Effect.serviceOption(RemoteHosts));
    const ownerOf = ownersOf(remote?.machines);

    yield* inbound.route("POST", "thread-machine", (body) =>
      Effect.gen(function* () {
        const person = personOf(body?.["person"]);
        if (typeof person === "string") return refusal(400, person);
        const asked = body?.["threadId"];
        if (typeof asked !== "string" || asked === "")
          return refusal(400, "`threadId` is a thread's id");
        const id = ThreadId.make(asked);
        return yield* Effect.gen(function* () {
          const thread = Option.getOrUndefined(yield* store.getThread(id).pipe(Effect.option));
          const reader = { subject: person.id };
          if (thread === undefined || !readerMay(reader, privacyOf(id)))
            return refusal(404, NOT_READABLE);
          if (!readerMay(reader, readableByOf(id))) return refusal(409, ONLY_READS);
          if (!(yield* mayReachThread(store.getThread, ownerOf, id)))
            return refusal(409, NOT_YOUR_MACHINE);
          if (thread.awaitingMachine !== undefined) return answer({ state: "starting" });
          const checkout = effectiveCheckout(thread);
          if (remote === undefined || isLocalHost(checkout)) return refusal(409, NO_MACHINE);
          const hostId = hostOf(checkout);
          if (machineHoldsUnreadable(reader, hostId)) return refusal(409, SHARED_MACHINE);
          const { machines, stops } = remote;
          if ((machines.get(hostId) ?? machines.awayOf(hostId)) === undefined)
            return refusal(409, MACHINE_FORGOTTEN);
          const blocked = stops.blocked(hostId, id);
          if (blocked !== undefined) return refusal(409, blocked);
          if (stops.stalled(hostId) !== undefined) return refusal(409, RESUME_STALLED);
          const online = yield* remote.connection(hostId).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (online && stops.holding(hostId)) return answer({ state: "starting" });
          if (online)
            return answer({
              state:
                stops.resuming(hostId) && !stops.isThreadBack(hostId, id) ? "restoring" : "ready",
            });
          if (stops.wanted(hostId)) return answer({ state: "starting" });
          if (body?.["start"] === false) return refusal(409, ASLEEP);
          const now = yield* Clock.currentTimeMillis;
          yield* preWake.ahead(id, now + PERSON_WAIT_MS, "person");
          if (machines.get(hostId) === undefined) return refusal(409, machines.whyNotBack(hostId));
          yield* store
            .appendActorEvents(actorEventsOf(person, "thread.machine", { threadId: id }, now))
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logError("thread machine: who started it could not be kept", cause),
              ),
            );
          return answer({ state: "starting", began: true });
        }).pipe(
          Effect.provideService(ActingPerson, person.id),
          Effect.provideService(RoutedFor, { person: person.id }),
        );
      }),
    );
  }),
);
