import * as Schema from "effect/Schema";
import { ThreadId } from "./ids.ts";

/** Who wrote a user-role input: the user at a Gram surface, or Gram itself (a notice). */
export const InputAuthor = Schema.Literals(["user", "server"]);
export type InputAuthor = typeof InputAuthor.Type;

/**
 * Whose words ever entered a thread: the signed-in people who wrote, answered or changed something
 * in it, or in a thread that sent it words, and whether anyone nobody knows did. What its agent
 * looked up by itself (a file, a web page) isn't in it.
 */
export const ThreadWords = Schema.Struct({
  people: Schema.Array(Schema.String),
  unknown: Schema.Boolean,
  /** Those of `people` who wrote here signed in, not only from a chat outside. */
  writers: Schema.Array(Schema.String),
  /**
   * Of some of it nobody can tell where it came from, so another signed-in person may have written
   * it. What is known to come from outside (`WordsFields.fromOutside`) is `unknown` and not this.
   */
  untold: Schema.Boolean,
});
export type ThreadWords = typeof ThreadWords.Type;

/** What a thread's own agent said. `held` is whose words that thread held as it said it. */
export const OwnWords = Schema.Struct({ of: ThreadId, held: Schema.optionalKey(ThreadWords) });
export type OwnWords = typeof OwnWords.Type;

/**
 * Whose words a message carries beside its writer's, and the id its sender knows it by, as
 * `UserInput` and its message keep them. On another thread's message, `wordsFrom` is its sender.
 */
export const WordsFields = {
  /**
   * On a notice Gram wrote (`author` `server`), the threads whose words it carries on, none where
   * it is only Gram's own. Absent, someone nobody knows may have written part of it, such as a
   * comment on GitHub (`ThreadWords`). Never set by a client.
   */
  wordsFrom: Schema.optionalKey(Schema.Array(ThreadId)),
  /**
   * With `wordsFrom`: the signed-in people whose words it carries as well, such as who changed the
   * charter a digest tells of. `null` is someone nobody knows. Never set by a client.
   */
  wordsBy: Schema.optionalKey(Schema.Array(Schema.NullOr(Schema.String))),
  /**
   * What an orchestrator's own agent sent its worker. The worker holds everyone's words that thread
   * held then, but they don't count against that same thread as the worker reports back to it, which
   * has them already. Other text sent under its name, as a brief's footer, is in `wordsFrom` and
   * `wordsBy`. Never set by a client.
   */
  ownWords: Schema.optionalKey(Schema.Array(OwnWords)),
  /**
   * It holds text the person who sent it didn't write, such as an issue, a review comment or what
   * an app composed for them. A client says so of what it puts in; it can only be counted against
   * the thread (`ThreadWords`).
   */
  quotesOthers: Schema.optionalKey(Schema.Literal(true)),
  /**
   * All it carries of nobody known's came from outside Gram: GitHub, a chat or an event. Whoever
   * puts the text in says so. Without it those words count as `ThreadWords.untold` too.
   */
  fromOutside: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The id its sender gave it (`thread.send`'s `clientMessageId`), which the message keeps in the
   * queue and the conversation, so the window that sent it knows its own copy. The server sets it
   * from the call; the agent never reads it.
   */
  clientMessageId: Schema.optionalKey(Schema.String),
};
