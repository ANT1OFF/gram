import * as Schema from "effect/Schema";
import { RecapView, ThreadSuggestions } from "./assist.ts";
import { ThreadBrowserStatus } from "./domain.ts";
import { DraftStash } from "./draft-stash.ts";
import { ThreadId } from "./ids.ts";

/**
 * Per-thread metadata read in one round trip when switching to a thread: browser status, stashed
 * drafts, prompt history, and optionally the recap and suggested replies when the focused pane
 * needs them.
 */
export const ThreadHydrateFields = {
  threadId: ThreadId,
  includeRecap: Schema.optionalKey(Schema.Boolean),
  includeSuggestions: Schema.optionalKey(Schema.Boolean),
};

export const ThreadHydrateResult = Schema.Struct({
  browserStatus: ThreadBrowserStatus,
  stashes: Schema.Array(DraftStash),
  promptHistory: Schema.Array(Schema.String),
  recap: Schema.optionalKey(Schema.NullOr(RecapView)),
  suggestions: Schema.optionalKey(Schema.NullOr(ThreadSuggestions)),
});
export type ThreadHydrateResult = typeof ThreadHydrateResult.Type;
