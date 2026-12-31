import * as Schema from "effect/Schema";

export const EMBEDDING_WIRE_VERSION = 1;

/**
 * What a decision is asked about. An open set on the wire: these are the ones this build sends,
 * and a receiver should answer one it doesn't know as it would any other.
 */
export const DecisionAction = Schema.Literals([
  "spawn",
  "push",
  "pr.open",
  "pr.merge",
  "pr.close",
  "release",
  "workflow.run",
  "repo.delete",
  "connector.call",
  "host.place",
  "outward",
  "device",
  "conversation.reply",
]);
export type DecisionAction = typeof DecisionAction.Type;

/** Who caused something: a person (whose `id` is known only behind a fronted sign-in) or a thread. */
export const EmbeddingActor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person"), id: Schema.optionalKey(Schema.String) }),
  Schema.Struct({
    kind: Schema.Literal("thread"),
    id: Schema.String,
    onBehalfOf: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("system") }),
]);
export type EmbeddingActor = typeof EmbeddingActor.Type;

/** The thread an action is taken in. */
export const DecisionThread = Schema.Struct({
  id: Schema.String,
  workspaceId: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.Literals(["orchestrator", "worker", "plain"])),
  spawnedByThreadId: Schema.optionalKey(Schema.String),
});
export type DecisionThread = typeof DecisionThread.Type;

/**
 * The second call for an action a person approved after the first call answered `ask`: the
 * receiver checks the answerer was allowed to, and the action runs only on `allow`.
 */
export const DecisionApproval = Schema.Struct({
  /** The `id` of the call that answered `ask`. */
  decisionId: Schema.String,
  /** The approval card's id, as `ask.opened` carried it. */
  askId: Schema.String,
  answeredBy: Schema.optionalKey(Schema.String),
});
export type DecisionApproval = typeof DecisionApproval.Type;

/** The body POSTed to the decision endpoint. */
export const DecisionRequest = Schema.Struct({
  v: Schema.Literal(EMBEDDING_WIRE_VERSION),
  /** Unique per call: an idempotency key, and what `approval.decisionId` and events refer to. */
  id: Schema.String,
  /** Epoch ms. */
  at: Schema.Number,
  action: DecisionAction,
  /** An agent acting in its turn, or a person acting in the app. */
  initiator: Schema.Literals(["agent", "person"]),
  actor: EmbeddingActor,
  thread: DecisionThread,
  /**
   * What is known about the action, all optional. A push or pull request action: `command` (an
   * agent's own shell line), `repo` (owner/name), `ref`, `base`, `number`, `method`, `draft`,
   * `title`. A connector call: `server`, `tool`, `input`. A spawn: `title`, `project`, `model`,
   * `machine`. Placing work on a host: `host`, `command`, `folder`. A request to a person's lent
   * device (`device`): `kind` (`exec`, `read`, `list` or `app`), `device`, `person`, `folder` (its
   * label), `path` or `cwd` as the device will take it, and `command`; for `app`, `app` (its name)
   * and `step` instead.
   */
  detail: Schema.Record(Schema.String, Schema.Unknown),
  approval: Schema.optionalKey(DecisionApproval),
});
export type DecisionRequest = typeof DecisionRequest.Type;

/** Whom an `ask` is for; kept on the approval and echoed in `ask.opened`. */
export const DecisionAssignee = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("person"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("role"), role: Schema.String }),
]);
export type DecisionAssignee = typeof DecisionAssignee.Type;

/**
 * The decision endpoint's 200 answer. `ask` puts the action to a person on an approval card. Any
 * other status, a timeout or a body that doesn't read as this is taken as `refuse`.
 */
export const DecisionResponse = Schema.Struct({
  decision: Schema.Literals(["allow", "refuse", "ask"]),
  /** Shown to the person and the agent with a refusal, and on the card with an `ask`. */
  reason: Schema.optionalKey(Schema.String),
  assignees: Schema.optionalKey(Schema.Array(DecisionAssignee)),
  title: Schema.optionalKey(Schema.String),
});
export type DecisionResponse = typeof DecisionResponse.Type;

/**
 * The event types this build sends; an open set on the wire.
 *
 * - `sink.started`: the server started, with `data.threads`, every open thread as `thread.upsert`
 *   would send it, so a receiver can put right anything a crash kept from the outbox, and
 *   `data.openAsks`, every card open now as `{id, shown?}` (`shown` the card's key, as
 *   `ask.opened` carried it, for an answer through `asks/answer` to name): any other card a
 *   receiver holds open is withdrawn (a server that restarts drops its cards, so the list is then
 *   empty).
 *   `data.restarted` is true on the first one a server process sends.
 * - `thread.upsert` `{id, title?, role?, status?, spawnedByThreadId?, machine?, model?, createdBy?,
 *   limitWait?}` (`machine` names the machine for workers a worker was put on, and is absent for a
 *   thread on its orchestrator's own; `createdBy` is the id of the signed-in person who started the
 *   thread, where known; `limitWait` `{kind, resumeAt, since, resetsAt?, cancelled?, detail?}`, epoch ms, while
 *   the thread waits out a provider limit: idle then, but not done, as it resumes on its own at
 *   `resumeAt` unless `cancelled`; absent once the wait has ended, and every change to it sends
 *   the thread again),
 *   `thread.removed` `{id}`, `thread.status` `{id, status, idle}`.
 * - `ask.opened` `{id, kind, shown?, title, toolName?, command?, description?, reason?,
 *   warning?, questions?, plan?, planTruncated?, decisionId?, assignees?}`. An approval carries, where it
 *   has them, the exact `command` its call runs (up to 10,000 characters), the model's own
 *   `description` of the call and the `reason` it asks (the permission rule or mode that held it),
 *   and the `warning` the agent's runtime or Gram gives about it, which no model wrote and a
 *   receiver shows before the answer, each up to 1,000, with hidden characters shown, so a receiver can show what is decided. `shown` is the card's own key: an answer through `asks/answer`
 *   to a card that has one must carry it, and is taken only by that card, never by a later one
 *   an agent raised under the same `id` (409 `InvalidState` without it, 404 with another). A question carries `questions`, each `{question, header?, options: [{label,
 *   description?}], multiSelect}`, what a receiver needs to answer it through `asks/answer`: the
 *   answer is keyed by each `question` and names choices by `label`, exactly as given here. A
 *   question ask too large to carry whole carries none. A plan carries `plan`, its Markdown, cut
 *   and marked `planTruncated` past 50,000 characters. A worker's own question (`WQ7`, an
 *   orchestrator's worker asking the user a decision) opens as a question ask once it waits on the
 *   user, with the id `wq:<workspaceId>:<WQ id>`, `workerQuestion` naming it, and the worker's
 *   `context` and `recommended` pick where it gave them; it is answered through `asks/answer` like
 *   any question, and resolved however it closed: `answered` only for a person's answer, wherever
 *   they gave it, and `withdrawn` for one dismissed, withdrawn or settled by its orchestrator.
 *   `sink.started`'s `openAsks` lists those still waiting. An item of Waiting on you opens as
 *   `{id: "wt:<threadId>:<itemId>", kind: "wait", wait, shown: "r<revision>", title, body?,
 *   copy?, link?, assignees?}`, `wait` being `decision`, `review`, `action` or `draft`; an edit
 *   opens it again under a new `shown`, and `sink.started` lists every open item, a restart
 *   keeping them (`docs/EMBEDDING.md`, "Waiting on you as asks").
 * - `ask.resolved` `{id, how, decision?, answeredBy?, proof?, ending?}`: `how` is `answered` when a person
 *   answered it and `withdrawn` when it went unanswered (the turn stopped, the session went, the
 *   agent took it back). `decision` is the person's `approve` or `reject` of an approval or a
 *   plan; `answeredBy` is their id, where the server knows who is signed in. `proof`, with sign-in
 *   through a fronting proxy, is the request the answer came in, exactly as received:
 *   `{statement, method, path, body}`, the front's signed statement and what it signed, for a
 *   receiver to check who answered without taking the server's word for it. A `wt:` ask's
 *   `ending` is how its item ended (`done`, `dismissed`, `withdrawn`), and its `how` is the same
 *   but for `answered`, a person's Done through `asks/answer`.
 * - `featureCard.upsert` `{id: "<workspaceId>/<feature>", title, status, version, paused?, openPr?,
 *   workers}`. `openPr` is true while GitHub has a pull request of the feature open.
 * - `workspace.described` `{workspaces, id?, readableBy?, readers?, description?, leftOut?}`: how the
 *   workspace `id` works, as `workspace-controls` answers it, sent at the server's start and when it
 *   changes. `workspaces` names every workspace there is, so a receiver drops the others; with none
 *   left it comes alone. `readableBy` is the one person who may read it, with `readers` beside them;
 *   absent, everyone may. What did not fit `SINK_DESCRIPTION_MAX_BYTES` is counted in `leftOut`, by
 *   its name in the description, and a setting left out is named in `leftOut.settings`.
 * - `usage` `{turnId?, model?, inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?,
 *   costUsd?, contextTokens?, contextWindow?, cacheExpiresAt?}`. `contextTokens` is the latest
 *   request's whole prompt and `contextWindow` the model's, where the agent reports them. A
 *   turn's last reading, sent once it ends, carries `cacheExpiresAt`: epoch ms its prompt cache
 *   can first expire (its last request plus the lifetime it asked for), where that is known.
 *   Counts and times only.
 * - `decision` `{id, action, decision, reason?}`: each call to the decision hook and its outcome.
 * - `conversation.reply` `{id, conversation, text}`: a thread answering one of the host's
 *   conversations it owns (`reply`), for the host to post there. `id` is the reply's own, the same
 *   however often it is sent, so a receiver posts it once.
 * - `conversation.owner` `{conversation, owner?}`: the thread that owns a conversation now, by its
 *   id; absent after a return or release that leaves it without an owner. A host sends the
 *   conversation's next messages to `owner` when it is present.
 * - `turn.cut` `{id, turnId, startedAt}`: a turn of the thread `id` that a restart of the server or
 *   the loss of its machine cut off; `startedAt` is when it began, epoch ms. Sent before anything
 *   carries it on, so a receiver that guards calls made outside knows which came before the cut.
 *   Whether it is carried on, the thread's next `thread.status` says.
 * - `message` `{id, rev, role, turnId?, at, seq, message, truncated?, kept?}`: a thread's stored message,
 *   sent only when the deployment asks for messages. Once when the message settles (a person's
 *   message as it is stored, a reply when it has finished streaming), and again each time the
 *   stored message changes afterwards; never while it streams. `rev` is the stored revision: a
 *   receiver keeps the highest it has seen for an `id`. `at` is when the message was written,
 *   epoch ms, and `seq` its place in its thread. `message` is the stored message as the server
 *   gives it to its own web app. One event is at most `SINK_MESSAGE_EVENT_MAX_BYTES`, or what the
 *   deployment says its receiver takes (`GRAM_EVENT_SINK_MESSAGE_MAX_BYTES`): a message over that
 *   keeps its text and has its largest tool results cut first, each cut marked, and
 *   `truncated` is then true. A server whose state is in a store (`GRAM_STORE_URL`) says `kept`:
 *   the store has this revision whole, so an event stays within `SINK_MESSAGE_EVENT_MAX_BYTES`
 *   and is for finding the message, not for keeping it. The event's `actor` is the signed-in person, on a message a person
 *   sent. A thread's `thread.removed` takes its messages with it.
 * - `messages.removed` `{ids}`: messages a rewind took out of the thread for good, sent as `message`
 *   is: a receiver drops what it holds of them. More than 500 are told in several events.
 */
export const SinkEventType = Schema.Literals([
  "sink.started",
  "thread.upsert",
  "thread.removed",
  "thread.status",
  "thread.queue",
  "thread.background",
  "ask.opened",
  "ask.resolved",
  "featureCard.upsert",
  "workspace.described",
  "usage",
  "sideChat.usage",
  "messages.removed",
  "decision",
  "message",
  "conversation.reply",
  "conversation.owner",
  "turn.cut",
  "device.connected",
  "device.disconnected",
  "device.requested",
  "device.answered",
  "device.finished",
]);
export type SinkEventType = typeof SinkEventType.Type;

/** The most one workspace's `description` is, in bytes of its JSON. */
export const SINK_DESCRIPTION_MAX_BYTES = 256 * 1024;

/** The most one `message` event is, in bytes of its JSON, unless the deployment allows more. */
export const SINK_MESSAGE_EVENT_MAX_BYTES = 256 * 1024;

/**
 * What stands where a `message` event cut something to fit: in place of a tool's `output` or
 * `input`, or as the `data` of the `data-truncated` part that replaces any other part. `bytes` is
 * the JSON size of what was cut.
 */
export const SinkTruncated = Schema.Struct({
  truncated: Schema.Literal(true),
  bytes: Schema.Int,
  /** The type of a part replaced whole. */
  part: Schema.optionalKey(Schema.String),
});
export type SinkTruncated = typeof SinkTruncated.Type;

/**
 * On a call that a front holding calls for a sleeping deployment may drop instead of waking it,
 * since it is made again: a POST to the sink whose events all happened with nobody at work and which
 * nothing else waits behind, and a read through the GitHub route. That read, over TLS, also offers
 * this name as a protocol (ALPN), for a front that can't read its headers.
 */
export const CAN_WAIT_HEADER = "x-gram-can-wait";

/** One event of the sink's sequence. */
export const SinkEvent = Schema.Struct({
  /** From 1, with no gaps, per `source`. */
  seq: Schema.Int,
  /** Epoch ms the event was recorded. */
  at: Schema.Number,
  type: Schema.String,
  threadId: Schema.optionalKey(Schema.String),
  workspaceId: Schema.optionalKey(Schema.String),
  actor: Schema.optionalKey(EmbeddingActor),
  data: Schema.Record(Schema.String, Schema.Unknown),
});
export type SinkEvent = typeof SinkEvent.Type;

/** The body POSTed to the sink endpoint: consecutive events, lowest `seq` first. */
export const SinkBatch = Schema.Struct({
  v: Schema.Literal(EMBEDDING_WIRE_VERSION),
  /** The outbox's own id, made with it: a new outbox is a new source, whose `seq` starts at 1. */
  source: Schema.String,
  events: Schema.Array(SinkEvent),
});
export type SinkBatch = typeof SinkBatch.Type;

/**
 * The sink endpoint's 200 answer: the highest `seq` it durably holds for the source, with nothing
 * missing below it. It is the authority: the next batch starts at `ack + 1`, whether that is
 * ahead of the batch just sent or behind it. Delivery is at least once, so a receiver ignores a
 * `seq` at or below its own. `takes` names the event types it keeps of those that are sent only to
 * a receiver that says so: `workspace.described`, whose description another would log whole.
 */
export const SinkAck = Schema.Struct({
  ack: Schema.Int,
  takes: Schema.optional(Schema.Array(Schema.String)),
});
export type SinkAck = typeof SinkAck.Type;

/**
 * A piece of a message still being written, by its message, part and place in the part. Part `-1` is
 * the message without its parts. Piece `0` of a part is the part as JSON, and each piece after it a
 * JSON string that its `text` goes on with. No piece ends inside a word or a private key block, so
 * a receiver can hide what a piece must not show without seeing the others.
 */
export const LivePiece = Schema.Struct({
  message: Schema.String,
  part: Schema.Int,
  piece: Schema.Int,
  body: Schema.String,
});
export type LivePiece = typeof LivePiece.Type;

/**
 * What a turn has written so far, POSTed beside the sink (`GRAM_EVENT_SINK_LIVE_URL`) for a receiver
 * that shows it to people. Only the threads the last answer named are sent, and only what changed;
 * `full` says the pieces are all there are. `run` is when the server started, so a later server's
 * always win, and `rev` counts a thread's sends in it. Nothing here is a record: a message's own
 * `message` event is.
 */
export const LivePush = Schema.Struct({
  v: Schema.Literal(EMBEDDING_WIRE_VERSION),
  run: Schema.Int,
  turns: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      turnId: Schema.String,
      rev: Schema.Int,
      full: Schema.Boolean,
      /** The messages of the turn still open, in order, each with how many parts it has. */
      messages: Schema.Array(Schema.Struct({ id: Schema.String, parts: Schema.Int })),
      pieces: Schema.Array(LivePiece),
    }),
  ),
  /** Threads whose turn is over: what is held of them goes. */
  over: Schema.Array(Schema.String),
});
export type LivePush = typeof LivePush.Type;

/** The answer: the threads somebody follows, each with the `run` and `rev` held of it, if any. */
export const LiveAnswer = Schema.Struct({
  watched: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      run: Schema.optionalKey(Schema.Int),
      rev: Schema.optionalKey(Schema.Int),
    }),
  ),
});
export type LiveAnswer = typeof LiveAnswer.Type;
