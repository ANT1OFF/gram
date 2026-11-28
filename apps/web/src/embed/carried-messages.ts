import type { ThreadId, UserInput } from "@gram/contracts";

import type { Api } from "@/api/types";

import type { ShellMessage, ShellMessages } from "./contract";

const offered = (
  threadId: ThreadId,
  input: UserInput,
  mode: ShellMessage["mode"],
): ShellMessage | undefined =>
  input.notice !== undefined || input.origin !== undefined
    ? undefined
    : { threadId, text: input.text, mode, files: input.attachments?.length ?? 0 };

/**
 * The API with each message a person writes (`send`, `steer`) offered to the embedding app first
 * (`ShellContributions.messages`). One the app takes goes no further; one it leaves goes to Gram's
 * server as it would without the option.
 */
export const carryMessages = (api: Api, messages: ShellMessages): Api => {
  const send: Api["send"] = async (threadId, input, options) => {
    const message = offered(threadId, input, "queue");
    const carried = message === undefined ? undefined : await messages.send(message);
    return carried === undefined ? api.send(threadId, input, options) : { queued: carried.queued };
  };
  const steer: Api["steer"] = async (threadId, input, options) => {
    const message = offered(threadId, input, options?.interrupt === true ? "interrupt" : "steer");
    const carried = message === undefined ? undefined : await messages.send(message);
    if (carried === undefined) await api.steer(threadId, input, options);
  };
  return new Proxy(api, {
    get(target, key) {
      if (key === "send") return send;
      if (key === "steer") return steer;
      // oxlint-disable-next-line anti-slop/no-reflect-get -- a Proxy trap forwards through Reflect
      const value: unknown = Reflect.get(target, key, target);
      return value;
    },
  });
};
