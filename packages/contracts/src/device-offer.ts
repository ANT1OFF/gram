import * as Schema from "effect/Schema";
import { SignedTurnGrant } from "./device.ts";

/**
 * Why a message written in the desktop app carries no grant, as the app told the page:
 *
 * - `not-lent`: this computer lends the message's workspace nothing.
 * - `not-connected`: it does, but isn't connected for it now.
 * - `paused`: the person paused lending.
 * - `unknown`: the app didn't say, as one older than this doesn't.
 */
export const DeviceNoGrantReason = Schema.Literals([
  "not-lent",
  "not-connected",
  "paused",
  "unknown",
]);
export type DeviceNoGrantReason = typeof DeviceNoGrantReason.Type;

/** Names one message's offer to ask the app again. The page makes it up; it grants nothing. */
export const DeviceOfferId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{16,64}$/));

/** What a message from the desktop app carries in place of a grant. The page's word, no proof. */
export const DeviceNoGrant = Schema.Struct({
  why: DeviceNoGrantReason,
  /** Where in the app the person changes that, in the app's own words. */
  how: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  /** The app can be asked again if the turn wants this computer (`thread.deviceWanted`). */
  offer: Schema.optionalKey(DeviceOfferId),
});
export type DeviceNoGrant = typeof DeviceNoGrant.Type;

/** What the app answered once a turn wanted the computer: a grant, or why there is none. */
export const DeviceOfferAnswer = Schema.Union([
  Schema.Struct({ deviceGrant: SignedTurnGrant }),
  Schema.Struct({ why: Schema.Literals(["declined", ...DeviceNoGrantReason.literals]) }),
]);
export type DeviceOfferAnswer = typeof DeviceOfferAnswer.Type;
