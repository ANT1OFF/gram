import { InvalidState, type QueueItemId, ThreadRpcs, type UserInput } from "@gram/contracts";
import * as Effect from "effect/Effect";
import type { DeviceTurns } from "../../device/turns.ts";
import { ActingPerson } from "../../embedding/person.ts";
import type { ThreadStoreShape } from "../../persistence/thread-store.ts";
import type { ThreadRuntimesShape } from "../../runtime/thread-runtimes-shape.ts";
import { clientInput, screenedInput } from "../../runtime/user-input.ts";
import type { Handlers } from "./common.ts";

const messageRpcs = [...ThreadRpcs.requests.values()];
const sendRpc = messageRpcs.find((rpc) => rpc._tag === "thread.send")!;
const steerRpc = messageRpcs.find((rpc) => rpc._tag === "thread.steer")!;

/** What a person writes to a thread, and what their desktop app says of the computer it is from. */
export const messageHandlers = (
  runtimes: Pick<ThreadRuntimesShape, "send" | "steer">,
  store: Pick<ThreadStoreShape, "getSettings" | "messageReceipt">,
  deviceTurns: DeviceTurns | undefined,
) => {
  const screened = <A, E, R>(
    sent: UserInput,
    go: (input: UserInput) => Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    sent.screen === undefined
      ? go(clientInput(sent))
      : Effect.flatMap(store.getSettings, (settings) => go(screenedInput(sent, settings)));
  return {
    "thread.deviceWanted": ({ threadId, offer }) =>
      Effect.flatMap(ActingPerson, (person) =>
        deviceTurns === undefined || person === undefined
          ? Effect.succeed({ wanted: false })
          : deviceTurns.wanted(threadId, person, offer),
      ),
    "thread.deviceAnswer": ({ threadId, offer, answer }) =>
      Effect.flatMap(ActingPerson, (person) =>
        deviceTurns === undefined || person === undefined
          ? Effect.succeed({ bound: false })
          : deviceTurns.answered(threadId, person, offer, answer),
      ),
    "thread.send": ({ threadId, input: sent, clientMessageId, deviceGrant, deviceNone }) =>
      screened(sent, (input) => {
        const send = runtimes.send(threadId, input);
        return store.messageReceipt(
          threadId,
          clientMessageId,
          ["send", input],
          sendRpc.successSchema,
          sendRpc.errorSchema,
          deviceTurns === undefined
            ? send
            : Effect.flatMap(ActingPerson, (person) =>
                deviceTurns.sending(threadId, person, deviceGrant, send, deviceNone),
              ),
        );
      }),
    "thread.steer": ({
      threadId,
      input: sent,
      clientMessageId,
      interrupt,
      deviceGrant,
      deviceNone,
    }) =>
      screened(sent, (input) => {
        const steer = (messageId?: QueueItemId) =>
          runtimes.steer(threadId, input, {
            pastCard: true,
            keep: true,
            ...(interrupt === true ? { interrupt } : {}),
            ...(messageId === undefined ? {} : { messageId }),
          });
        return store.messageReceipt(
          threadId,
          clientMessageId,
          interrupt === true ? ["interrupt", input] : ["steer", input],
          steerRpc.successSchema,
          steerRpc.errorSchema,
          (deviceTurns === undefined
            ? steer()
            : Effect.flatMap(ActingPerson, (person) =>
                deviceTurns.steering(threadId, person, deviceGrant, steer, deviceNone),
              )
          ).pipe(
            Effect.catchTag("SteerUnconfirmed", ({ message }) =>
              Effect.fail(new InvalidState({ message, threadId, kept: "conversation" })),
            ),
          ),
        );
      }),
  } satisfies Partial<Handlers>;
};
