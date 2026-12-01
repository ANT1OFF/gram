import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** The Gram tool an agent publishes a connected source's open items with. */
export const OPEN_ITEMS_TOOL = "set_open_items";

/** The most items one call shows; a source with more says so in `more`. */
export const OPEN_ITEMS_MAX = 30;

/**
 * What an open item is: something waiting on the person, an approval they may give, a run that
 * failed, one still running, or anything else worth a glance.
 */
export const OpenItemKind = Schema.Literals(["waiting", "approval", "failed", "running", "info"]);
export type OpenItemKind = typeof OpenItemKind.Type;

const Text = (max: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max));

const HttpLink = Schema.String.check(
  Schema.isMaxLength(2000),
  Schema.isPattern(/^https?:\/\/[^\s]+$/),
);

/** One item from a connected source, as its own tools described it. */
export const OpenItem = Schema.Struct({
  kind: OpenItemKind,
  title: Text(200),
  detail: Schema.optionalKey(Text(300)),
  /** When it was raised or happened, as an ISO time. */
  at: Schema.optionalKey(Text(40)),
  /** The source's own page for it, where the person answers it. */
  link: Schema.optionalKey(HttpLink),
  /** The source's id for it, so a question about it can name it. */
  ref: Schema.optionalKey(Text(200)),
});
export type OpenItem = typeof OpenItem.Type;

/** `set_open_items`' input: every open item of one source, replacing what it showed before. */
export const OpenItemsInput = Schema.Struct({
  /** The source's name, as the person knows it. */
  source: Text(60),
  items: Schema.Array(OpenItem).check(Schema.isMaxLength(OPEN_ITEMS_MAX)),
  /** How many more there are beyond `items`. */
  more: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** What the agent couldn't read, so the list may be short. */
  notChecked: Schema.optionalKey(Schema.Array(Text(200)).check(Schema.isMaxLength(10))),
});
export type OpenItemsInput = typeof OpenItemsInput.Type;

const decode = Schema.decodeUnknownOption(OpenItemsInput);

/** A tool call's input as open items, or nothing when it isn't one. */
export const readOpenItems = (input: unknown): OpenItemsInput | undefined =>
  Option.getOrUndefined(decode(input));
