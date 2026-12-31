import { describe, expect, it } from "@effect/vitest";
import type { WaitId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import {
  completeTurn,
  makeWorld,
  prBadge,
  watchedPr,
  withServer,
} from "../orchestration/test-harness.ts";
import { nextDigest, withWorker } from "../orchestration/worker-question-harness.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import { ThreadWaits } from "../waits/service.ts";

// An item that asks the user to review or merge a pull request ends with it: done once merged,
// withdrawn once closed, and only where it was open while the item waited.

const REPO = "acme/widgets";
const pull = (number: number) => ({ repo: REPO, number });
const badge = (number: number, state: "OPEN" | "MERGED" | "CLOSED") =>
  prBadge({ number, state, url: `https://github.com/${REPO}/pull/${number}` });

const ask = (number: number, title: string, more: Record<string, unknown> = {}) => ({
  kind: "review",
  title,
  link: `https://github.com/${REPO}/pull/${number}`,
  ...more,
});

describe("Waiting on you and its pull requests", () => {
  it.effect("ends a worker's items as their pull requests end, and leaves the others", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      return yield* withServer(
        world,
        Effect.gen(function* () {
          const store = yield* ThreadStore;
          const waits = yield* ThreadWaits;
          const { worker } = yield* withWorker(world);
          const threadId = worker.thread.id;
          const add = (input: unknown) =>
            worker.session
              .callTool("wait_on_user", input)
              .pipe(Effect.map((answer) => (answer as { id: WaitId }).id));
          // Merged before it was asked about: trying it out is still the user's.
          yield* watchedPr(world, pull(1), badge(1, "MERGED"));
          const tryIt = yield* add(ask(1, "Try the new inbox"));
          const review = yield* add(ask(2, "Review the inbox"));
          const setKey = yield* add(
            ask(2, "Set the key", { kind: "action", keepAfterMerge: true }),
          );
          const replaced = yield* add(ask(3, "Review the first try"));

          for (const number of [2, 3]) yield* watchedPr(world, pull(number), badge(number, "OPEN"));
          expect(yield* waits.open(threadId)).toHaveLength(4);
          yield* watchedPr(world, pull(1), badge(1, "MERGED"));
          yield* watchedPr(world, pull(2), badge(2, "MERGED"));
          yield* watchedPr(world, pull(3), badge(3, "CLOSED"));

          expect((yield* waits.open(threadId)).map((item) => item.id)).toEqual([tryIt, setKey]);
          expect(yield* store.getWait(threadId, review)).toMatchObject({
            resolvedBy: "gram",
            note: `${REPO}#2 was merged`,
          });
          expect(yield* store.getWait(threadId, replaced)).toMatchObject({
            resolvedBy: "gram",
            ending: "withdrawn",
          });
          // The worker reads of both with its next message, and isn't woken for them.
          expect((yield* waits.draftNote(threadId, []))?.note).toContain(
            "with the pull request it linked to",
          );
          expect(yield* store.listWaitWakes(threadId)).toEqual([]);

          // Opened again by the user, it is theirs until they say otherwise.
          yield* waits.resolve(threadId, review, undefined);
          yield* watchedPr(world, pull(2), badge(2, "MERGED"));
          expect((yield* waits.open(threadId)).map((item) => item.id)).toContain(review);
        }),
      );
    }),
  );

  it.effect("updates the review that waits rather than ask for the same one twice", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      return yield* withServer(
        world,
        Effect.gen(function* () {
          const waits = yield* ThreadWaits;
          const { worker } = yield* withWorker(world);
          const first = yield* worker.session.callTool("wait_on_user", ask(4, "Review it"));
          const second = yield* worker.session.callTool("wait_on_user", ask(4, "Review it again"));
          expect(second).toMatchObject({ id: (first as { id: WaitId }).id, open: 1 });
          expect(yield* waits.open(worker.thread.id)).toMatchObject([{ title: "Review it again" }]);
        }),
      );
    }),
  );

  it.effect("tells an orchestrator that what it waited for was merged", () =>
    Effect.gen(function* () {
      const world = yield* makeWorld;
      return yield* withServer(
        world,
        Effect.gen(function* () {
          const waits = yield* ThreadWaits;
          const { session, thread } = yield* withWorker(world);
          yield* session.callTool("wait_on_user", ask(5, "Merge the inbox", { kind: "action" }));
          yield* completeTurn(session);
          yield* watchedPr(world, pull(5), badge(5, "OPEN"));
          yield* watchedPr(world, pull(5), badge(5, "MERGED"));
          expect(yield* nextDigest(session)).toContain(`${REPO}#5 was merged`);
          expect(yield* waits.open(thread.id)).toEqual([]);
        }),
      );
    }),
  );
});
