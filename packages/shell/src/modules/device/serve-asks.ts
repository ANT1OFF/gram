import type { AsksResult } from "@gram/contracts/host";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { HostedDevice } from "./hosted-device.ts";

const NONE: AsksResult = { ok: false, why: "Hosted features are off in this app." };
const MALFORMED: AsksResult = { ok: false, why: "The request isn't one the app sends." };

const isRequest = Schema.is(
  Schema.Struct({
    type: Schema.Literal("asks.request"),
    id: Schema.String.check(Schema.isMaxLength(64)),
    op: Schema.optional(Schema.Unknown),
  }),
);

const Text = (most: number) => Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(most));

const decodeSend = Schema.decodeUnknownOption(
  Schema.Struct({
    origin: Text(512),
    workspaceId: Text(128),
    account: Text(256),
    batch: Schema.Unknown,
  }),
);

/** Answers one request from the server about its asks, or undefined for any other message. */
export const answerAsks = async (
  message: unknown,
  device: HostedDevice | undefined,
): Promise<{ type: "asks.response"; id: string; result: AsksResult } | undefined> => {
  if (!isRequest(message)) return undefined;
  const respond = (result: AsksResult) => ({
    type: "asks.response" as const,
    id: message.id,
    result,
  });
  if (device === undefined) return respond(NONE);
  if (message.op === "targets") return respond({ ok: true, targets: device.asksTargets() });
  if (message.op !== "send") return respond(MALFORMED);
  const send = decodeSend(message);
  if (Option.isNone(send)) return respond(MALFORMED);
  const { origin, workspaceId, account, batch } = send.value;
  return respond(await device.sendAsks(origin, workspaceId, account, batch));
};

/** Serves the server's requests about its asks: each answered on `reply`, never thrown. */
export const serveAsksMessage = (
  message: unknown,
  device: HostedDevice | undefined,
  reply: (message: unknown) => void,
): void => {
  if (!isRequest(message)) return;
  void answerAsks(message, device)
    .catch(() => ({
      type: "asks.response" as const,
      id: message.id,
      result: { ok: false as const, why: "The app couldn't make the call." },
    }))
    .then((response) => {
      if (response !== undefined) reply(response);
    });
};
