import type { GramUIMessage, ThreadId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { ThreadStoreShape } from "../persistence/thread-store.ts";
import { carrying } from "../persistence/words-sources.ts";
import type { WrittenText } from "../persistence/workspace-texts.ts";
import { othersAmong } from "./turn-input.ts";

/** A text of the workspace's that another person wrote part of, or nobody known. */
export type TextOfOthers = Pick<WrittenText, "called" | "kind">;

const wordsOnly = (text: string) => ` ${text.replaceAll(/[^\p{L}\p{N}_-]+/gu, " ").trim()} `;

const saidIn = (inputs: ReadonlyArray<GramUIMessage>) =>
  wordsOnly(
    inputs
      .flatMap(({ parts }) => parts.map((part) => (part.type === "text" ? part.text : "")))
      .join("\n"),
  );

/**
 * The texts of the thread's workspace that `inputs` tell or name and that aren't `person`'s alone, by
 * what they are called and never by what they say, so a person knows which one to take out.
 */
export const textsOfOthers = (
  store: Pick<ThreadStoreShape, "getThread" | "getWorkspace" | "textsWithWriters" | "threadWords">,
  threadId: ThreadId,
  inputs: ReadonlyArray<GramUIMessage>,
  person: string,
): Effect.Effect<ReadonlyArray<TextOfOthers>> =>
  Effect.gen(function* () {
    const { workspaceId } = yield* store.getThread(threadId);
    if (workspaceId === undefined) return [];
    const texts = yield* store.textsWithWriters(yield* store.getWorkspace(workspaceId));
    const said = saidIn(inputs);
    const found: Array<TextOfOthers> = [];
    for (const { called, kind, toldAs, writers } of texts) {
      if (!said.includes(wordsOnly(toldAs))) continue;
      const { ownWords = [], wordsBy = [], wordsFrom } = carrying(writers, threadId);
      const people = wordsBy.map((each) => each ?? undefined);
      const holds = { people, threads: wordsFrom, own: ownWords };
      if ((yield* othersAmong(store, holds, person, threadId)) !== undefined)
        found.push({ called, kind });
    }
    return found;
  }).pipe(Effect.orElseSucceed(() => []));
