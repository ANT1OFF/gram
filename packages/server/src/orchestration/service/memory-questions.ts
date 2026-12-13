import {
  QUESTIONS_FILE,
  type MemoryQuestion,
  type MemoryWrite,
  type ServerEvent,
  type WorkspaceId,
} from "@gram/contracts";
import {
  findStoredQuestions,
  QUESTIONS_VIEW_STALE,
  readQuestionsEdit,
  renderQuestionsView,
  renderStoredQuestions,
  storedQuestionList,
  storedQuestionsOf,
  type StoredMemoryQuestions,
} from "@gram/contracts/server";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { makeKeyedLock } from "../../git/keyed-lock.ts";
import { redactText } from "../../logging/redact.ts";
import { memoryRevision, type MemoryError } from "../memory.ts";
import type { OrchestrationKit } from "./kit.ts";

/**
 * An orchestrator's questions in the server's store, beside its workers' (the outbox's
 * `memoryQuestions`): the record, every question asked, open and closed, with no cap. `questions.md`
 * in its memory is a bounded view written from it (`renderQuestionsView`): every open question and
 * the newest closed ones, so it always fits memory's cap for one file however many questions a
 * workspace has had. A change is saved in the store before the file is written, and a file that
 * can't be written fails nothing: it is logged and written again the next time. An edit someone
 * made to the file (a dream, a person, a restored version) is read in first (`readQuestionsEdit`),
 * which takes only the questions it adds; the memory tools refuse to edit the file.
 */
export interface MemoryQuestionsShape {
  /**
   * Every question the store holds as one text in the file's shape, with any edit to the file read
   * in first; `undefined` with none. Longer than the file once that can't hold them all.
   */
  read(workspaceId: WorkspaceId): Effect.Effect<string | undefined, MemoryError>;
  /** `questions.md` as the store writes it, read in first like `read`; `undefined` with none. */
  view(workspaceId: WorkspaceId): Effect.Effect<string | undefined, MemoryError>;
  /** The questions, open and closed, as `read`. */
  list(workspaceId: WorkspaceId): Effect.Effect<readonly MemoryQuestion[], MemoryError>;
  /** The questions with an id, or holding some words, from the whole store (`findStoredQuestions`). */
  find(
    workspaceId: WorkspaceId,
    query: string,
  ): Effect.Effect<ReturnType<typeof findStoredQuestions>, MemoryError>;
  /**
   * A change to the questions: `change` is given every question as `read` has them, and what it
   * returns becomes the store, then the file. One at a time in a workspace. `write` is the file's
   * write, absent when the file couldn't be written; the change is in the store either way.
   */
  modify<A, E>(
    workspaceId: WorkspaceId,
    change: (current: string) => Effect.Effect<{ readonly content: string; readonly result: A }, E>,
  ): Effect.Effect<
    {
      readonly write: MemoryWrite | undefined;
      readonly result: A;
      readonly revision: string | undefined;
    },
    MemoryError | E
  >;
  /**
   * Reads an edit made to the file since the store last wrote it, and writes the file back from
   * the store. Whether the file changed; a file the store already wrote is left alone.
   */
  settle(workspaceId: WorkspaceId): Effect.Effect<boolean, MemoryError>;
}

const viewOf = (content: string | undefined): string =>
  content === undefined ? "" : memoryRevision(content);

const storeWithFileReadIn = (
  stored: StoredMemoryQuestions | undefined,
  current: string | undefined,
): StoredMemoryQuestions => {
  if (stored === undefined) return storedQuestionsOf(current, "");
  if (stored.view === viewOf(current)) return stored;
  return readQuestionsEdit(stored, current).stored;
};

const made = <A>(content: string, result: A) => ({
  next: storedQuestionsOf(redactText(content), ""),
  result,
});

const none = (after?: StoredMemoryQuestions): after is undefined =>
  after === undefined || (after.view === "" && after.entries.length === 0);

class RefusedChange<E> {
  readonly error: E;
  constructor(error: E) {
    this.error = error;
  }
}

export const makeMemoryQuestions = (
  kit: Pick<OrchestrationKit, "memory" | "readOutbox" | "updateOutbox" | "hub">,
) =>
  Effect.gen(function* () {
    const { memory, readOutbox, updateOutbox, hub } = kit;
    const locks = makeKeyedLock<WorkspaceId>();
    const stored = (workspaceId: WorkspaceId) =>
      Effect.map(readOutbox(workspaceId), (outbox) => outbox.memoryQuestions);
    const readFile = (workspaceId: WorkspaceId) =>
      memory
        .read(workspaceId, QUESTIONS_FILE)
        .pipe(Effect.catchTag("NotFound", () => Effect.succeed(undefined)));
    const save = (workspaceId: WorkspaceId, memoryQuestions: StoredMemoryQuestions) =>
      updateOutbox(workspaceId, (outbox) => [{ ...outbox, memoryQuestions }, undefined] as const);

    const modifyLocked = <A, E>(
      workspaceId: WorkspaceId,
      change: (
        current: string,
      ) => Effect.Effect<{ readonly content: string; readonly result: A }, E>,
    ) =>
      Effect.gen(function* () {
        const before = yield* stored(workspaceId);
        let done: { readonly result: A; readonly changed: boolean } | undefined;
        const written = yield* Effect.result(
          memory.modify(workspaceId, QUESTIONS_FILE, (current) =>
            Effect.gen(function* () {
              const outcome = yield* Effect.result(
                change(renderStoredQuestions(storeWithFileReadIn(before, current))),
              );
              if (Result.isFailure(outcome))
                return yield* Effect.fail(new RefusedChange(outcome.failure));
              const { next, result } = made(outcome.success.content, outcome.success.result);
              const content = renderQuestionsView(next);
              yield* save(workspaceId, {
                ...next,
                view: memoryRevision(redactText(redactText(content))),
              });
              done = { result, changed: content !== current };
              return { content, result: undefined };
            }),
          ),
        );
        if (Result.isSuccess(written)) {
          return { ...done!, write: written.success.write, revision: written.success.revision };
        }
        const failure = written.failure;
        if (failure instanceof RefusedChange) return yield* Effect.fail(failure.error);
        if (done !== undefined) {
          yield* Effect.logWarning("questions.md not written; the store has the change", failure);
          yield* hub.publish({ type: "memory.changed", workspaceId });
          return { ...done, write: undefined, revision: undefined };
        }
        if (before === undefined) return yield* Effect.fail(failure);
        yield* Effect.logWarning("questions.md not read; changed in the store alone", failure);
        const outcome = yield* change(renderStoredQuestions(before));
        const { next, result } = made(outcome.content, outcome.result);
        yield* save(workspaceId, { ...next, view: QUESTIONS_VIEW_STALE });
        yield* hub.publish({ type: "memory.changed", workspaceId });
        return { result, changed: false, write: undefined, revision: undefined };
      });

    const settleLocked = (workspaceId: WorkspaceId) =>
      Effect.gen(function* () {
        const before = yield* stored(workspaceId);
        const read = yield* Effect.result(readFile(workspaceId));
        if (Result.isFailure(read)) {
          if (before === undefined) return yield* Effect.fail(read.failure);
          yield* Effect.logWarning("questions.md not read; the store stands", read.failure);
          return false;
        }
        const current = read.success;
        if (before === undefined ? current === undefined : before.view === viewOf(current)) {
          return false;
        }
        const { changed } = yield* modifyLocked(workspaceId, (content) =>
          Effect.succeed({ content, result: undefined }),
        );
        if (changed) yield* hub.publish({ type: "memory.changed", workspaceId });
        return changed;
      });

    const settled = <A>(workspaceId: WorkspaceId, then: (after?: StoredMemoryQuestions) => A) =>
      locks.withLock(
        workspaceId,
        Effect.gen(function* () {
          yield* settleLocked(workspaceId);
          return then(yield* stored(workspaceId));
        }),
      );

    const shape: MemoryQuestionsShape = {
      read: (workspaceId) =>
        settled(workspaceId, (after) => (none(after) ? undefined : renderStoredQuestions(after))),
      view: (workspaceId) =>
        settled(workspaceId, (after) => (none(after) ? undefined : renderQuestionsView(after))),
      list: (workspaceId) =>
        settled(workspaceId, (after) => (after === undefined ? [] : storedQuestionList(after))),
      find: (workspaceId, query) =>
        settled(workspaceId, (after) =>
          findStoredQuestions(after ?? storedQuestionsOf(undefined, ""), query),
        ),
      modify: (workspaceId, change) =>
        locks.withLock(
          workspaceId,
          Effect.map(modifyLocked(workspaceId, change), ({ write, result, revision }) => ({
            write,
            result,
            revision,
          })),
        ),
      settle: (workspaceId) => locks.withLock(workspaceId, settleLocked(workspaceId)),
    };

    yield* hub
      .internalEvents(
        (event): event is ServerEvent & { readonly type: "dreams.changed" } =>
          event.type === "dreams.changed",
        "questions.md after a dream",
      )
      .pipe(
        Stream.runForEach((event) =>
          shape
            .settle(event.workspaceId)
            .pipe(Effect.catch((error) => Effect.logWarning("questions.md not read back", error))),
        ),
        Effect.forkScoped,
      );
    return shape;
  });
