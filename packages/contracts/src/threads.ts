import * as Schema from "effect/Schema";
import { HostId, MessageId, RequestId, ThreadId, TurnId } from "./ids.ts";
import { UIMessageSchema } from "./ui-message.ts";

/** How one answer of `thread.respondMany` went. */
export const RespondManyResult = Schema.Struct({
  threadId: ThreadId,
  requestId: RequestId,
  ok: Schema.Boolean,
  /** Why it wasn't given, when `ok` is false. */
  error: Schema.optionalKey(Schema.String),
});
export type RespondManyResult = typeof RespondManyResult.Type;

export const CheckoutRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("current"),
    /**
     * The joined machine whose own clone of the project's repository the thread runs in, as it is.
     * Only a headless Gram, which runs no work itself, places a thread so; absent for this machine.
     */
    hostId: Schema.optionalKey(HostId),
  }),
  Schema.Struct({
    kind: Schema.Literal("newWorktree"),
    branch: Schema.String,
    base: Schema.optionalKey(Schema.String),
    /**
     * `branch` is one `origin` has, to go on with from its commit there (`takeUpOriginBranch`), and
     * `base` is `origin/<branch>`. A machine older than this answers with another base. `ifThere`:
     * a new branch where `origin` has none of that name, and never `origin`'s default.
     */
    fromOrigin: Schema.optionalKey(Schema.Literals([true, "ifThere"])),
    /** The branch is someone else's (`Checkout.untrusted`); only ever narrows what is copied in. */
    untrusted: Schema.optionalKey(Schema.Boolean),
    /**
     * The joined machine the worktree is made on, from its own clone of the project's repository;
     * absent for this machine.
     */
    hostId: Schema.optionalKey(HostId),
  }),
  Schema.Struct({ kind: Schema.Literal("existingWorktree"), path: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("machineFolder"),
    hostId: HostId,
    path: Schema.String,
  }),
]);
export type CheckoutRequest = typeof CheckoutRequest.Type;

/** The machine a checkout request is placed on: the one it names, else this one (`undefined`). */
export const checkoutRequestHost = (request: CheckoutRequest): HostId | undefined =>
  request.kind === "existingWorktree" ? undefined : request.hostId;

/**
 * Where a message its caller sent stands, by the id it was sent under (`thread.messageStatus`), asked
 * when the answer to `thread.send` or `thread.steer` was lost. Asking sends nothing. `none` when the server never had it;
 * `underWay` while it is being taken; `taken` once it is in the thread's queue or conversation;
 * `refused`, with why; `unfinished` when the server stopped halfway, so it may have been taken.
 */
export const MessageStatus = Schema.Struct({
  state: Schema.Literals(["none", "underWay", "taken", "refused", "unfinished"]),
  message: Schema.optionalKey(Schema.String),
});
export type MessageStatus = typeof MessageStatus.Type;

export const SendResult = Schema.Struct({
  /** True when a turn was running and the input joined the queue. */
  queued: Schema.Boolean,
  /** The turn the input started, where it started one. */
  turnId: Schema.optionalKey(TurnId),
});
export type SendResult = typeof SendResult.Type;

/**
 * When a running turn meets `thread.restartSession`: `interrupt` ends it as interrupted and
 * restarts at once, `afterTurn` restarts once it ends.
 */
export const RestartMidTurn = Schema.Literals(["interrupt", "afterTurn"]);
export type RestartMidTurn = typeof RestartMidTurn.Type;

/**
 * What `thread.restartSession` did: `restarting` stops the session and opens it again now,
 * `afterTurn` does once the running turn ends, and `noSession` restarted nothing, since the thread
 * has no conversation yet and its first message opens a session that reads everything anyway.
 */
export const RestartSessionResult = Schema.Literals(["restarting", "afterTurn", "noSession"]);
export type RestartSessionResult = typeof RestartSessionResult.Type;

/**
 * What `thread.startSession` did: `starting` opened the thread's session, and `open` found one open
 * or opening already.
 */
export const StartSessionResult = Schema.Literals(["starting", "open"]);
export type StartSessionResult = typeof StartSessionResult.Type;

export const ThreadSearchHit = Schema.Struct({
  threadId: ThreadId,
  messageId: Schema.optionalKey(MessageId),
  title: Schema.String,
  snippet: Schema.String,
  /** Matched ranges in `snippet`, as UTF-16 offsets with `end` exclusive. */
  highlights: Schema.optionalKey(
    Schema.Array(Schema.Struct({ start: Schema.Int, end: Schema.Int })),
  ),
});
export type ThreadSearchHit = typeof ThreadSearchHit.Type;

/** A page of a thread's older history (`thread.history`). */
export const ThreadHistoryPage = Schema.Struct({
  messages: Schema.Array(UIMessageSchema),
  /** There is more history before these. */
  earlier: Schema.Boolean,
});
export type ThreadHistoryPage = typeof ThreadHistoryPage.Type;

export const ThreadSearchResult = Schema.Struct({
  hits: Schema.Array(ThreadSearchHit),
  /** More hits than `limit`. */
  truncated: Schema.Boolean,
});
export type ThreadSearchResult = typeof ThreadSearchResult.Type;
