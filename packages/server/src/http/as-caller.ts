import * as Effect from "effect/Effect";
import { HttpServerRequest } from "../platform/unstable.ts";
import { ReadingAs } from "../embedding/readable-by.ts";
import { markActor, unmarkActor } from "./actor.ts";
import type { Actor } from "./fronted-identity.ts";

/** `effect` served as `request`'s, marked as `actor`'s when there is one and as nobody's otherwise. */
export const asCaller = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  request: HttpServerRequest.HttpServerRequest,
  actor?: Actor,
) =>
  Effect.provideService(
    actor === undefined ? effect : Effect.provideService(effect, ReadingAs, { subject: actor.id }),
    HttpServerRequest.HttpServerRequest,
    actor === undefined ? unmarkActor(request) : markActor(request, actor),
  );
