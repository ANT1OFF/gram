import type { SendResult, ThreadId, UserInput } from "@gram/contracts";

import type { SendOptions, ThreadsApi } from "./threads/types";

/** The threads API as the mock's core has it, before `takenOnce`. */
export type TakenThreads = Omit<ThreadsApi, "messageStatus">;

/**
 * The mock's `send` and `steer` with the server's receipts: a message keeps the id it was sent
 * under, and one sent again under the same id is the same message.
 */
export const takenOnce = (
  core: Pick<ThreadsApi, "send" | "steer">,
): Pick<ThreadsApi, "send" | "steer" | "messageStatus"> => {
  const send = core.send.bind(core);
  const steer = core.steer.bind(core);
  const receipts = new Map<string, SendResult>();
  const once = async (
    threadId: ThreadId,
    input: UserInput,
    options: SendOptions | undefined,
    take: (input: UserInput) => Promise<SendResult>,
  ): Promise<SendResult> => {
    const id = options?.clientMessageId;
    if (id === undefined) return take(input);
    const key = `${threadId} ${id}`;
    const before = receipts.get(key);
    if (before !== undefined) return before;
    const result = await take({ ...input, clientMessageId: id });
    receipts.set(key, result);
    return result;
  };
  return {
    send: (threadId, input, options) =>
      once(threadId, input, options, (keyed) => send(threadId, keyed)),
    steer: async (threadId, input, options) => {
      await once(threadId, input, options, async (keyed) => {
        await steer(threadId, keyed, options);
        return { queued: false };
      });
    },
    messageStatus: async (threadId, id) => ({
      state: receipts.has(`${threadId} ${id}`) ? "taken" : "none",
    }),
  };
};
