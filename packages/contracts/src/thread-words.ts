import * as Schema from "effect/Schema";
import { ThreadId } from "./ids.ts";

/** Who wrote a user-role input: the user at a Gram surface, or Gram itself (a notice). */
export const InputAuthor = Schema.Literals(["user", "server"]);
export type InputAuthor = typeof InputAuthor.Type;

/**
 * Whose words a message carries beside its writer's, as `UserInput` and its message keep it. On
 * another thread's message, `wordsFrom` is its sender.
 */
export const WordsFields = {
  /**
   * On a notice Gram wrote (`author` `server`), the threads whose words it carries on, none where
   * it is only Gram's own. Absent, someone nobody knows may have written part of it, such as a
   * comment on GitHub (`ThreadWords`). Never set by a client.
   */
  wordsFrom: Schema.optionalKey(Schema.Array(ThreadId)),
  /**
   * It holds text the person who sent it didn't write, such as an issue, a review comment or what
   * an app composed for them. A client says so of what it puts in; it can only be counted against
   * the thread (`ThreadWords`).
   */
  quotesOthers: Schema.optionalKey(Schema.Literal(true)),
};

/**
 * Whose words ever entered a thread: the signed-in people who wrote, answered or changed something
 * in it, or in a thread that sent it words, and whether anyone nobody knows did. What its agent
 * looked up by itself (a file, a web page) isn't in it.
 */
export interface ThreadWords {
  readonly people: ReadonlyArray<string>;
  readonly unknown: boolean;
}
