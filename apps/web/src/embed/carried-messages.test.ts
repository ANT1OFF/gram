import { ThreadId, type UserInput } from "@gram/contracts";
import { describe, expect, it, vi } from "vitest";

import type { Api } from "@/api/types";

import { carryMessages } from "./carried-messages";
import type { ShellMessage } from "./contract";

const thread = ThreadId.make("thread-1");

const serverApi = () => {
  const send = vi.fn(async () => ({ queued: false }));
  const steer = vi.fn(async () => undefined);
  const rename = vi.fn(async () => undefined);
  return { api: { send, steer, rename } as unknown as Api, send, steer, rename };
};

describe("messages the embedding app carries", () => {
  it("gives the app a message it takes, and Gram's server never sees it", async () => {
    const server = serverApi();
    const offered: ShellMessage[] = [];
    const api = carryMessages(server.api, {
      send: async (message) => {
        offered.push(message);
        return { queued: true };
      },
    });
    const file = { name: "a.png" } as unknown as NonNullable<UserInput["attachments"]>[number];
    expect(await api.send(thread, { text: "Continue.", attachments: [file] })).toEqual({
      queued: true,
    });
    await api.steer(thread, { text: "Look here." });
    await api.steer(thread, { text: "Stop and answer." }, { interrupt: true });
    expect(offered).toEqual([
      { threadId: thread, text: "Continue.", mode: "queue", files: 1 },
      { threadId: thread, text: "Look here.", mode: "steer", files: 0 },
      { threadId: thread, text: "Stop and answer.", mode: "interrupt", files: 0 },
    ]);
    expect(server.send).not.toHaveBeenCalled();
    expect(server.steer).not.toHaveBeenCalled();
  });

  it("leaves to Gram's server what the app leaves, and never offers a notice or a thread's message", async () => {
    const server = serverApi();
    const carry = vi.fn(async (): Promise<{ queued: boolean } | undefined> => undefined);
    const api = carryMessages(server.api, { send: carry });
    await api.send(thread, { text: "Mine." });
    await api.steer(thread, { text: "Steer." }, { interrupt: true });
    expect(server.send).toHaveBeenCalledWith(thread, { text: "Mine." }, undefined);
    expect(server.steer).toHaveBeenCalledWith(thread, { text: "Steer." }, { interrupt: true });
    carry.mockClear();
    const origin = { threadId: ThreadId.make("other") };
    await api.send(thread, { text: "From another thread.", origin } as unknown as UserInput);
    expect(carry).not.toHaveBeenCalled();
    await api.rename(thread, "Renamed");
    expect(server.rename).toHaveBeenCalledWith(thread, "Renamed");
  });

  it("gives the person the app's refusal and sends nothing on", async () => {
    const server = serverApi();
    const api = carryMessages(server.api, {
      send: async () => {
        throw new Error("Only people who may use this agent write to it.");
      },
    });
    await expect(api.send(thread, { text: "Hi." })).rejects.toThrow(
      "Only people who may use this agent write to it.",
    );
    expect(server.send).not.toHaveBeenCalled();
  });
});
