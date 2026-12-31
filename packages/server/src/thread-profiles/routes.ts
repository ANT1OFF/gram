import { embeddingOn } from "@gram/contracts";
import {
  PROFILE_MOVE_PATH,
  PROFILE_START_PATH,
  ProfileMoveRequest,
  type ProfileMoveResponse,
  ProfileStartRequest,
  type ProfileStartResponse,
  PROFILE_WAIT_MESSAGE_MAX,
  PROFILE_WAIT_PATH,
  ProfileWaitRequest,
  type ProfileWaitResponse,
  THREAD_READERS_PATH,
  ThreadReadersRequest,
  type ThreadReadersResponse,
} from "@gram/contracts/server";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { authTarget } from "../http/auth-target.ts";
import { setReaders } from "../embedding/thread-readers.ts";
import { ThreadStore, type ThreadStoreShape } from "../persistence/thread-store.ts";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "../platform/unstable.ts";
import { ProfileStarters } from "./service.ts";
import type { ProfileStarter } from "./start.ts";

export { PROFILE_MOVE_PATH, PROFILE_START_PATH, PROFILE_WAIT_PATH, THREAD_READERS_PATH };

const BODY_MAX = 2_000_000;

const refuse = (message: string, status: number) =>
  HttpServerResponse.jsonUnsafe({ error: message }, { status });

const notThere = HttpServerResponse.text("not found", { status: 404 });

const decodeRequest = Schema.decodeUnknownEffect(ProfileStartRequest);
const decodeMove = Schema.decodeUnknownEffect(ProfileMoveRequest);
const decodeWait = Schema.decodeUnknownEffect(ProfileWaitRequest);
const decodeReaders = Schema.decodeUnknownEffect(ThreadReadersRequest);

/**
 * Headers the answer carries for the service-call record (`server.ts`): which thread, where, and
 * whether this call made it. Nothing the body doesn't already say, beside the machine asked for.
 */
export const PROFILE_START_RECORD = {
  thread: "x-gram-thread",
  created: "x-gram-created",
  host: "x-gram-host",
  moved: "x-gram-moved",
} as const;

/** What `PROFILE_START_RECORD`'s headers on `response` say, for the service-call record. */
export const profileStartRecordOf = (
  response: HttpServerResponse.HttpServerResponse,
): Record<string, unknown> => {
  const thread = response.headers[PROFILE_START_RECORD.thread];
  if (thread === undefined) return {};
  const host = response.headers[PROFILE_START_RECORD.host];
  const moved = response.headers[PROFILE_START_RECORD.moved];
  return {
    threadId: thread,
    ...(moved === undefined
      ? { created: response.headers[PROFILE_START_RECORD.created] === "true" }
      : { moved: moved === "true" }),
    ...(host === undefined ? {} : { hostId: host }),
  };
};

const jsonBodyAt = (
  path: string,
  on: Effect.Effect<boolean>,
): Effect.Effect<
  { readonly value?: unknown; readonly answer?: HttpServerResponse.HttpServerResponse },
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (authTarget(request.url)?.path !== path) return { answer: notThere };
    if (!(yield* on)) return { answer: notThere };
    if (request.method !== "POST")
      return {
        answer: HttpServerResponse.text("method not allowed", {
          status: 405,
          headers: { allow: "POST" },
        }),
      };
    if (!(request.headers["content-type"] ?? "").toLowerCase().startsWith("application/json"))
      return { answer: refuse("Send the body as application/json.", 415) };
    const length = Number(request.headers["content-length"]);
    if (Number.isFinite(length) && length > BODY_MAX)
      return { answer: refuse(`The body is larger than ${BODY_MAX} bytes.`, 413) };
    const text = yield* request.text.pipe(
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(BODY_MAX)),
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (text === undefined)
      return {
        answer: refuse(`The body couldn't be read, or is larger than ${BODY_MAX} bytes.`, 413),
      };
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { answer: refuse("The body is not JSON.", 400) };
    }
    return { value };
  });

/** Answers the path. `on` is the hosted features setting, read per request. */
export const profileStartRoute = (
  starter: Pick<ProfileStarter, "startOne">,
  on: Effect.Effect<boolean>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const body = yield* jsonBodyAt(PROFILE_START_PATH, on);
    if (body.answer !== undefined) return body.answer;
    const value = body.value;
    const input = yield* decodeRequest(value, { onExcessProperty: "error" }).pipe(Effect.option);
    if (input._tag === "None")
      return refuse("Give the profile and the thread's id, and the machine's if it has one.", 400);
    const { profile, threadId, hostId, machine, startedBy, readableBy, readers } = input.value;
    return yield* starter
      .startOne(profile, { threadId, on: hostId, machine, startedBy, readableBy, readers })
      .pipe(
        Effect.map(({ thread, created }) =>
          HttpServerResponse.jsonUnsafe(
            {
              threadId: thread.id,
              created,
              ...(thread.awaitingMachine === undefined ? {} : { awaitingMachine: true }),
              ...(thread.readableBy === undefined ? {} : { readableBy: thread.readableBy }),
              ...(thread.readers === undefined || thread.readers.length === 0
                ? {}
                : { readers: thread.readers }),
            } satisfies ProfileStartResponse,
            {
              headers: {
                [PROFILE_START_RECORD.thread]: thread.id,
                [PROFILE_START_RECORD.created]: String(created),
                ...(thread.checkout.hostId === undefined || thread.awaitingMachine !== undefined
                  ? {}
                  : { [PROFILE_START_RECORD.host]: thread.checkout.hostId }),
              },
            },
          ),
        ),
        Effect.catch((error) => Effect.succeed(refuse(error.message, 409))),
      );
  });

/** Answers the move path. `on` is the hosted features setting, read per request. */
export const profileMoveRoute = (
  starter: Pick<ProfileStarter, "moveOne">,
  on: Effect.Effect<boolean>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const body = yield* jsonBodyAt(PROFILE_MOVE_PATH, on);
    if (body.answer !== undefined) return body.answer;
    const input = yield* decodeMove(body.value, { onExcessProperty: "error" }).pipe(Effect.option);
    if (input._tag === "None")
      return refuse(
        "Give the thread's id and the machine's, and the profile if it has files.",
        400,
      );
    const { threadId, hostId, profile, lost, continueTurn, ...how } = input.value;
    return yield* starter
      .moveOne(threadId, hostId, profile, {
        lost: lost === true,
        continueTurn: continueTurn !== false,
        ...how,
      })
      .pipe(
        Effect.map(({ thread, moved }) =>
          HttpServerResponse.jsonUnsafe(
            { threadId: thread.id, hostId, moved } satisfies ProfileMoveResponse,
            {
              headers: {
                [PROFILE_START_RECORD.thread]: thread.id,
                [PROFILE_START_RECORD.host]: hostId,
                [PROFILE_START_RECORD.moved]: String(moved),
              },
            },
          ),
        ),
        Effect.catch((error) => Effect.succeed(refuse(error.message, 409))),
      );
  });

/** Answers the wait path. `on` is the hosted features setting, read per request. */
export const profileWaitRoute = (
  starter: Pick<ProfileStarter, "waitOne">,
  on: Effect.Effect<boolean>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const body = yield* jsonBodyAt(PROFILE_WAIT_PATH, on);
    if (body.answer !== undefined) return body.answer;
    const input = yield* decodeWait(body.value, { onExcessProperty: "error" }).pipe(Effect.option);
    if (
      input._tag === "None" ||
      (input.value.failed !== undefined && input.value.failed.length > PROFILE_WAIT_MESSAGE_MAX)
    )
      return refuse(
        `Give the thread's id, and why no machine is coming in at most ${PROFILE_WAIT_MESSAGE_MAX} characters, or nothing to begin the wait again.`,
        400,
      );
    const { threadId, failed } = input.value;
    return yield* starter.waitOne(threadId, { failed }).pipe(
      Effect.map((awaitingMachine) =>
        HttpServerResponse.jsonUnsafe({ threadId, awaitingMachine } satisfies ProfileWaitResponse, {
          headers: { [PROFILE_START_RECORD.thread]: threadId },
        }),
      ),
      Effect.catch((error) => Effect.succeed(refuse(error.message, 409))),
    );
  });

/** Answers the readers path. `on` is the hosted features setting, read per request. */
export const threadReadersRoute = (
  store: Pick<ThreadStoreShape, "getThread" | "listThreads" | "listClosed" | "setThreadReaders">,
  on: Effect.Effect<boolean>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const body = yield* jsonBodyAt(THREAD_READERS_PATH, on);
    if (body.answer !== undefined) return body.answer;
    const input = yield* decodeReaders(body.value, { onExcessProperty: "error" }).pipe(
      Effect.option,
    );
    if (input._tag === "None") return refuse("Give the thread's id and its readers.", 400);
    const { threadId, readers } = input.value;
    return yield* setReaders(store, threadId, readers).pipe(
      Effect.map((set) =>
        HttpServerResponse.jsonUnsafe(
          {
            threadId,
            readers: set.readers,
            threadIds: set.threadIds,
          } satisfies ThreadReadersResponse,
          { headers: { [PROFILE_START_RECORD.thread]: threadId } },
        ),
      ),
      Effect.catch((error) => Effect.succeed(refuse(error.message, 409))),
    );
  });

/** The routes on the server's router, under its auth middleware. */
export const ProfileStartRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const starter = yield* ProfileStarters;
    const store = yield* ThreadStore;
    const on = store.getSettings.pipe(
      Effect.map(embeddingOn),
      Effect.orElseSucceed(() => false),
    );
    return Layer.mergeAll(
      HttpRouter.add("*", PROFILE_START_PATH, () => profileStartRoute(starter, on)),
      HttpRouter.add("*", PROFILE_MOVE_PATH, () => profileMoveRoute(starter, on)),
      HttpRouter.add("*", PROFILE_WAIT_PATH, () => profileWaitRoute(starter, on)),
      HttpRouter.add("*", THREAD_READERS_PATH, () => threadReadersRoute(store, on)),
    );
  }),
);
