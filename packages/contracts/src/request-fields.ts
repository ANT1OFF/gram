import * as Schema from "effect/Schema";
import { RequestId } from "./ids.ts";

/** What every pending request says of itself. */
export const RequestFields = {
  id: RequestId,
  toolUseId: Schema.optionalKey(Schema.String),
  shown: Schema.optionalKey(Schema.String),
  /**
   * The server keeps the card when it restarts and takes an answer to it then
   * (`runtime/kept-cards.ts`), from whoever could answer it before: anyone who reaches the thread,
   * or for `lasting` not from a window's sign-in.
   */
  outlives: Schema.optionalKey(Schema.Literals(["anyone", "lasting"])),
  /**
   * A helper agent asks it, which may work on after the thread's own turn: the card stays when that
   * turn ends, until it is answered, its agent takes it back, the thread is stopped or its session ends.
   */
  helper: Schema.optionalKey(Schema.Literal(true)),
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
