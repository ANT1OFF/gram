import * as Layer from "effect/Layer";
import { ConversationFilesInboundLive } from "./conversation-files.ts";
import { IdleStopInboundLive } from "./idle-stop.ts";
import { ThreadChangeInboundLive } from "./thread-change.ts";
import { ThreadDeletesInboundLive } from "./thread-deletes.ts";
import { ThreadMessagesInboundLive } from "./thread-messages.ts";
import { ThreadNotesInboundLive } from "./thread-notes.ts";
import { ThreadStartsInboundLive } from "./thread-starts.ts";
import { ThreadWritersInboundLive } from "./thread-writers.ts";
import { WorkspaceControlsInboundLive } from "./workspace-controls.ts";
import { WorkspaceStartsInboundLive } from "./workspace-starts.ts";

/** What the embedding app may ask of a thread by itself: to start, take a message, files or notes, stop, be renamed or archived, or be deleted, who wrote in it, and of a workspace, a new one too. */
export const ThreadInboundLive = Layer.mergeAll(
  ThreadNotesInboundLive,
  IdleStopInboundLive,
  ThreadMessagesInboundLive,
  ThreadChangeInboundLive,
  ThreadDeletesInboundLive,
  ConversationFilesInboundLive,
  ThreadStartsInboundLive,
  ThreadWritersInboundLive,
  WorkspaceControlsInboundLive,
  WorkspaceStartsInboundLive,
);
