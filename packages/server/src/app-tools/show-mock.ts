import {
  AppToolError,
  checkoutRoots,
  mockRefKind,
  splitPreviewTarget,
  type Thread,
  type ThreadId,
} from "@gram/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { randomUUID } from "node:crypto";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { mockCard } from "../preview/mocks.ts";
import {
  localRoots,
  placedPath,
  type ThreadPlaces,
  withCopiesTakenBack,
} from "../preview/places.ts";
import type { ThreadRuntimesShape } from "../runtime/thread-runtimes.ts";
import { defineAppTool } from "./definition.ts";

const fail = (message: string) => new AppToolError({ tool: "show_mock", message });

/**
 * `show_mock`: puts a mock in front of the user as a card in the reply rather than a path: its
 * title and version, a thumbnail per direction from its `shots/` (dark and light when both were
 * taken) and Open in Preview. The card is built here, from the mock kit's `mock.json`, with every
 * path confined to the thread's folders or its shared folder (`mockCard`), and carried as a `mock`
 * data part. A mock on another machine is copied into the shared folder first (`placedPath`).
 */
export const showMockTool = (
  runtimes: Pick<ThreadRuntimesShape, "emitChunk">,
  store: Pick<ThreadStoreShape, "getThread">,
  placesOf: (thread: Thread) => Effect.Effect<ThreadPlaces> = (thread) =>
    Effect.succeed({
      roots: checkoutRoots(thread),
      shared: undefined,
      machine: undefined,
      secrets: [],
    }),
) =>
  defineAppTool({
    descriptor: {
      name: "show_mock",
      class: "self",
      description:
        "Show the user a UI mock as a card in your reply, instead of its path: title, version, a thumbnail per direction (dark and light when both exist) and Open in Preview. `path` is its mock.json, its folder under docs/design/mocks or a version page, relative to your folder or absolute, inside your worktree, repo or shared folder. Directions come from mock.json's `directions` ({name, board, shots: {dark, light}}), else its shots/ files. `version` picks one other than the current. An orchestrator can show a worker's mock from its worktree to relay it.",
    },
    input: Schema.Struct({
      path: Schema.NonEmptyString,
      version: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    }),
    handle: (threadId: ThreadId, { path, version }) =>
      Effect.gen(function* () {
        const thread = yield* store
          .getThread(threadId)
          .pipe(Effect.mapError(() => fail(`unknown thread ${threadId}`)));
        const places = yield* placesOf(thread);
        const named = splitPreviewTarget(path).path;
        const want = mockRefKind(named) === undefined ? "dir" : "file";
        const card = yield* withCopiesTakenBack((made) =>
          placedPath(places, named, want, made).pipe(
            Effect.flatMap((placed) =>
              mockCard(placed, localRoots(places), version, places.secrets),
            ),
          ),
        ).pipe(Effect.mapError((refused) => fail(refused.message)));
        yield* runtimes
          .emitChunk(threadId, { type: "data-mock", id: randomUUID(), data: card })
          .pipe(Effect.mapError(() => fail(`unknown thread ${threadId}`)));
        return {
          shown: card.title,
          ...(card.version === undefined ? {} : { version: card.version }),
          /** Where the card's page is: in the shared folder when it was brought from a machine. */
          page: card.page,
          directions: card.directions.map((direction) => ({
            name: direction.name,
            themes: Object.keys(direction.shots),
          })),
        };
      }),
  });
