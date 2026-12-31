import * as Layer from "effect/Layer";
import { ConversationFilesInboundLive } from "./conversation-files.ts";
import { IdleStopInboundLive } from "./idle-stop.ts";
import { ThreadBranchesInboundLive } from "./thread-branches.ts";
import { ThreadChangeInboundLive } from "./thread-change.ts";
import { ThreadDeletesInboundLive } from "./thread-deletes.ts";
import { ThreadMachineInboundLive } from "./thread-machine.ts";
import { ThreadMessagesInboundLive } from "./thread-messages.ts";
import { ThreadNotesInboundLive } from "./thread-notes.ts";
import { ThreadRewindsInboundLive } from "./thread-rewinds.ts";
import { ThreadSettingsInboundLive } from "./thread-settings.ts";
import { ThreadStartsInboundLive } from "./thread-starts.ts";
import { ThreadWritersInboundLive } from "./thread-writers.ts";
import { WorkspaceControlsInboundLive } from "./workspace-controls.ts";
import { WorkspaceDescriptionsLive } from "./workspace-descriptions.ts";
import { WorkspaceSharedInboundLive } from "./workspace-shared.ts";
import { WorkspaceStartsInboundLive } from "./workspace-starts.ts";

/** What the embedding app may ask of a thread by itself: to start, be branched or rewound at a message, take a message, files or notes, stop, be renamed or archived, run on another model, effort or mode, have its machine started, or be deleted, who wrote in it, and of a workspace, a new one too, with how each works told as it changes. */
export const ThreadInboundLive = Layer.mergeAll(
  ThreadNotesInboundLive,
  IdleStopInboundLive,
  ThreadMessagesInboundLive,
  ThreadChangeInboundLive,
  ThreadSettingsInboundLive,
  ThreadMachineInboundLive,
  ThreadDeletesInboundLive,
  ConversationFilesInboundLive,
  ThreadStartsInboundLive,
  ThreadBranchesInboundLive,
  ThreadRewindsInboundLive,
  ThreadWritersInboundLive,
  WorkspaceControlsInboundLive,
  WorkspaceDescriptionsLive,
  WorkspaceSharedInboundLive,
  WorkspaceStartsInboundLive,
);
