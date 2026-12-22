import {
  type HostedCompanionResponseMessage,
  type HostedCompanionResult,
  HostedCompanionSay,
  HostedCompanionWhere,
} from "@gram/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { HostedCompanions } from "./hosted-companion.ts";

const refused = (text: string): HostedCompanionResult => ({
  ok: false,
  problem: { kind: "refused", text },
});
const NONE = refused("Hosted features are off in this app.");
const MALFORMED = refused("The request isn't one the app sends.");

const isRequest = Schema.is(
  Schema.Struct({
    type: Schema.Literal("companion.request"),
    id: Schema.String.check(Schema.isMaxLength(64)),
    op: Schema.optional(Schema.Unknown),
  }),
);
const decodeWhere = Schema.decodeUnknownOption(HostedCompanionWhere);
const decodeSay = Schema.decodeUnknownOption(HostedCompanionSay);

const resultOf = async (
  message: { readonly op?: unknown },
  device: HostedCompanions,
): Promise<HostedCompanionResult> => {
  if (message.op === "targets") return { ok: true, targets: device.companionTargets() };
  if (message.op === "read") {
    const where = decodeWhere(message);
    return Option.isNone(where)
      ? MALFORMED
      : device.readCompanion(where.value.origin, where.value.workspaceId);
  }
  if (message.op !== "send") return MALFORMED;
  const say = decodeSay(message);
  if (Option.isNone(say)) return MALFORMED;
  const { origin, workspaceId, account, key, text } = say.value;
  const told = await device.tellCompanion(origin, workspaceId, { account, key, text });
  return told.ok ? { ok: true, sent: true } : told;
};

/** Answers one request from the server about a hosted companion, or undefined for any other message. */
export const answerCompanion = async (
  message: unknown,
  device: HostedCompanions | undefined,
): Promise<HostedCompanionResponseMessage | undefined> =>
  isRequest(message)
    ? {
        type: "companion.response",
        id: message.id,
        result: device === undefined ? NONE : await resultOf(message, device),
      }
    : undefined;

/** Serves the server's requests about hosted companions: each answered on `reply`, never thrown. */
export const serveCompanionMessage = (
  message: unknown,
  device: HostedCompanions | undefined,
  reply: (message: unknown) => void,
): void => {
  if (!isRequest(message)) return;
  void answerCompanion(message, device)
    .catch((): HostedCompanionResponseMessage => ({
      type: "companion.response",
      id: message.id,
      result: refused("The app couldn't make the call."),
    }))
    .then((response) => {
      if (response !== undefined) reply(response);
    });
};
