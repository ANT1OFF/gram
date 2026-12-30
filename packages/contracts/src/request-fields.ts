import * as Schema from "effect/Schema";
import { RequestId } from "./ids.ts";

/** What every pending request says of itself. */
export const RequestFields = {
  id: RequestId,
  toolUseId: Schema.optionalKey(Schema.String),
  shown: Schema.optionalKey(Schema.String),
};

/** On an approval nobody can allow from its card. */
export const AllowElsewhereFields = {
  /**
   * Why no Allow is offered, when what would run isn't known exactly (a Codex command approval
   * that came without its `command`): the card says this and offers Deny, and elsewhere Open.
   */
  allowWithheld: Schema.optionalKey(Schema.String),
  /**
   * The computer of `person` asks this (`device.exec` and the like), by the id it knows the request
   * by, and only there is it allowed: the card takes that person's no. With `place`, the app on that
   * computer draws the ask itself in the card's place (`HostedSiteBridge.asks`).
   */
  onDevice: Schema.optionalKey(
    Schema.Struct({
      requestId: Schema.String,
      place: Schema.Boolean,
      person: Schema.String,
      machine: Schema.Literals(["Mac", "computer"]),
      /** What that computer calls itself, where its app says. Sent to `person` alone. */
      name: Schema.optionalKey(Schema.String),
    }),
  ),
};
