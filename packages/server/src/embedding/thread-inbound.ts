import * as Layer from "effect/Layer";
import { ConversationFilesInboundLive } from "./conversation-files.ts";
import { IdleStopInboundLive } from "./idle-stop.ts";
import { ThreadMessagesInboundLive } from "./thread-messages.ts";
import { ThreadNotesInboundLive } from "./thread-notes.ts";
import { ThreadStartsInboundLive } from "./thread-starts.ts";

/** What the embedding app may ask of a thread by itself: to start, take a message, files or notes, or stop. */
export const ThreadInboundLive = Layer.mergeAll(
  ThreadNotesInboundLive,
  IdleStopInboundLive,
  ThreadMessagesInboundLive,
  ConversationFilesInboundLive,
  ThreadStartsInboundLive,
);
