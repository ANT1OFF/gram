import * as Schema from "effect/Schema";

const Text = (most: number) => Schema.String.check(Schema.isMaxLength(most));
const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const Origin = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512));
const WorkspaceId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

/** The most characters a message to a hosted companion holds. */
export const HOSTED_COMPANION_MESSAGE_MAX = 8000;
/** The most characters of one message Gram reads back. */
export const HOSTED_COMPANION_TEXT_MAX = 40_000;
/** How many messages of the conversation Gram reads, the newest. */
export const HOSTED_COMPANION_MESSAGES = 30;
const ITEMS_MOST = 50;

/** Which account of the server's is signed in, as an opaque mark: the same each time it signs in. */
export const HostedCompanionAccount = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);

/** Which hosted companion: a workspace of a server signed in to. */
export const HostedCompanionWhere = Schema.Struct({ origin: Origin, workspaceId: WorkspaceId });
export type HostedCompanionWhere = typeof HostedCompanionWhere.Type;

/** A hosted companion this machine can reach, with the names the server gives. */
export const HostedCompanionTarget = Schema.Struct({
  ...HostedCompanionWhere.fields,
  /** What the server calls itself: its word. */
  server: Text(256),
  workspace: Text(256),
  organisation: Text(256),
});
export type HostedCompanionTarget = typeof HostedCompanionTarget.Type;

/** One thing the companion waits on, works on, plans or finished, in the server's words. */
export const HostedCompanionItem = Schema.Struct({
  id: Name,
  kind: Schema.Literals(["ask", "goal", "task", "memory"]),
  title: Text(400),
  note: Schema.optionalKey(Text(1000)),
  /** Where it stands, in a word or two. */
  status: Schema.optionalKey(Text(120)),
  /** When it is due, or when it ended: an ISO time. */
  at: Schema.optionalKey(Text(64)),
  progress: Schema.optionalKey(Schema.Struct({ done: Schema.Number, of: Schema.Number })),
  /** The goal it is part of, by title. */
  under: Schema.optionalKey(Text(400)),
});
export type HostedCompanionItem = typeof HostedCompanionItem.Type;

const Items = Schema.Array(HostedCompanionItem).check(Schema.isMaxLength(ITEMS_MOST));

/**
 * The companion a hosted server keeps for a person in one of its workspaces, now: what it is called
 * and wears, its headline, and its work in four groups. The server is its only home: Gram keeps no
 * copy past what a window shows, and what waits on the person is decided on `page`.
 */
export const HostedCompanionView = Schema.Struct({
  name: Text(120),
  /** The figure the person picked there, by id. One Gram doesn't draw keeps the local skin. */
  figure: Text(64),
  /** Whether they have started it there. */
  started: Schema.Boolean,
  /** Where the person decides what waits on them: a page of the server's site. */
  page: Text(2048),
  headline: Schema.Struct({
    pose: Schema.Literals(["idle", "working", "needs", "error"]),
    text: Text(400),
  }),
  needs: Items,
  now: Items,
  next: Items,
  finished: Items,
});
export type HostedCompanionView = typeof HostedCompanionView.Type;

/** Where a message came from, when not the companion's own page. */
export const HostedCompanionOrigin = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("app"), name: Text(200) }),
  Schema.Struct({
    kind: Schema.Literal("chat"),
    name: Text(400),
    threadId: Text(128),
    by: Schema.Literals(["person", "assistant"]),
  }),
]);
export type HostedCompanionOrigin = typeof HostedCompanionOrigin.Type;

export const HostedCompanionMessage = Schema.Struct({
  id: Name,
  role: Schema.Literals(["user", "assistant"]),
  at: Text(64),
  text: Text(HOSTED_COMPANION_TEXT_MAX),
  origin: Schema.optionalKey(HostedCompanionOrigin),
  /** What was handed over with it, from another chat. */
  excerpt: Schema.optionalKey(Text(HOSTED_COMPANION_TEXT_MAX)),
  /** The companion's own schedule sent it, not the person. */
  automatic: Schema.optionalKey(Schema.Boolean),
});
export type HostedCompanionMessage = typeof HostedCompanionMessage.Type;

/** The newest of the one conversation the person has with it, oldest first. */
export const HostedCompanionConversation = Schema.Struct({
  working: Schema.Boolean,
  messages: Schema.Array(HostedCompanionMessage).check(Schema.isMaxLength(100)),
  /** There are older messages than these. */
  more: Schema.Boolean,
  /** The keys of messages that an earlier chat still had when this one took over, which it answers
   * without showing them as its own. */
  takenOver: Schema.optionalKey(Schema.Array(Text(200)).check(Schema.isMaxLength(100))),
});
export type HostedCompanionConversation = typeof HostedCompanionConversation.Type;

/**
 * Why it can't be read or written to now. `signIn`: only signing in to the server again helps, as
 * when the sign-in ended or never covered the companion. `offline`: the server didn't answer, which
 * passes. `refused`: the server said no, in `text`.
 */
export const HostedCompanionProblem = Schema.Struct({
  kind: Schema.Literals(["signIn", "offline", "refused"]),
  text: Text(400),
});
export type HostedCompanionProblem = typeof HostedCompanionProblem.Type;

/** The companion as it is now, or why it can't be read. What was read before still stands. */
export const HostedCompanionEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("seen"),
    account: HostedCompanionAccount,
    view: HostedCompanionView,
    conversation: HostedCompanionConversation,
  }),
  Schema.Struct({ type: Schema.Literal("problem"), problem: HostedCompanionProblem }),
]);
export type HostedCompanionEvent = typeof HostedCompanionEvent.Type;

/** A message the person typed. `key` makes a second send of it the same message. */
export const HostedCompanionSay = Schema.Struct({
  ...HostedCompanionWhere.fields,
  /** The account it was written for. It is never sent as another. */
  account: HostedCompanionAccount,
  key: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/u)),
  text: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HOSTED_COMPANION_MESSAGE_MAX),
  ),
});
export type HostedCompanionSay = typeof HostedCompanionSay.Type;

/** What the server asks the desktop app, which holds the sign-in, about hosted companions. */
export type HostedCompanionOp =
  | { readonly op: "targets" }
  | ({ readonly op: "read" } & HostedCompanionWhere)
  | ({ readonly op: "send" } & HostedCompanionSay);

export type HostedCompanionRequestMessage = {
  readonly type: "companion.request";
  readonly id: string;
} & HostedCompanionOp;

export type HostedCompanionResult =
  | { readonly ok: true; readonly targets: ReadonlyArray<HostedCompanionTarget> }
  | {
      readonly ok: true;
      readonly account: string;
      readonly view: HostedCompanionView;
      readonly conversation: HostedCompanionConversation;
    }
  | { readonly ok: true; readonly sent: true }
  | { readonly ok: false; readonly problem: HostedCompanionProblem };

export interface HostedCompanionResponseMessage {
  readonly type: "companion.response";
  readonly id: string;
  readonly result: HostedCompanionResult;
}
