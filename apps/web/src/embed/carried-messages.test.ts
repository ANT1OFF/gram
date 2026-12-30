import { type ModelRef, ThreadId, WorkspaceId, type UserInput } from "@gram/contracts/core";
import { describe, expect, it, vi } from "vitest";

import type { Api } from "@/api/types";

import { carryMessages } from "./carried-messages";
import type { ShellFreshSession, ShellMessage, ShellThreadCall } from "./contract";

const thread = ThreadId.make("thread-1");

const workspace = WorkspaceId.make("ws-1");

const serverApi = () => {
  const send = vi.fn(async () => ({ queued: false }));
  const steer = vi.fn(async () => undefined);
  const rename = vi.fn(async () => undefined);
  const interrupt = vi.fn(async () => undefined);
  const resumeAfterMachineLost = vi.fn(async () => undefined);
  const startFreshOn = vi.fn(async () => undefined);
  const orchestratorHandoff = vi.fn(async () => undefined);
  const listWorkspaces = vi.fn(async () => [
    { workspace: { id: workspace, orchestratorThreadId: thread } },
  ]);
  const calls = { interrupt, resumeAfterMachineLost, startFreshOn, orchestratorHandoff };
  return {
    api: { send, steer, rename, listWorkspaces, ...calls } as unknown as Api,
    send,
    steer,
    rename,
    ...calls,
  };
};

const model = {
  agent: "codex",
  model: "gpt-5",
  profileId: "corp",
  variant: "high",
  speed: "fast",
} as unknown as ModelRef;
const picked = {
  agent: "codex",
  model: "gpt-5",
  profileId: "corp",
  variant: "high",
  speed: "fast",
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

  it("names the message by the id it is sent under, and passes on the one its copy will carry", async () => {
    const server = serverApi();
    const ids: (string | undefined)[] = [];
    const api = carryMessages(server.api, {
      send: async (message, { arrivesAs }) => {
        ids.push(message.id);
        arrivesAs("app-m-1");
        return { queued: false };
      },
    });
    const arrivesAs = vi.fn();
    await api.send(thread, { text: "Continue." }, { clientMessageId: "m-1", arrivesAs });
    await api.steer(thread, { text: "Look." }, { clientMessageId: "m-2", interrupt: true });
    await api.send(thread, { text: "From a button." });
    expect(ids).toEqual(["m-1", "m-2", undefined]);
    expect(arrivesAs).toHaveBeenCalledExactlyOnceWith("app-m-1");
  });

  it("offers a thread's messages one at a time, in order, and holds back what waits behind a failed one", async () => {
    const answers: PromiseWithResolvers<{ queued: boolean }>[] = [];
    const offered: string[] = [];
    const api = carryMessages(serverApi().api, {
      send: (message) => {
        offered.push(message.text);
        const answer = Promise.withResolvers<{ queued: boolean }>();
        answers.push(answer);
        return answer.promise;
      },
    });
    const both = [api.send(thread, { text: "One." }), api.send(thread, { text: "Two." })];
    const other = api.send(ThreadId.make("other"), { text: "Elsewhere." });
    await Promise.resolve();
    expect(offered).toEqual(["One.", "Elsewhere."]);
    answers[1]!.resolve({ queued: false });
    await other;
    answers[0]!.reject(new Error("refused"));
    await expect(both[0]).rejects.toThrow("refused");
    await expect(both[1]).rejects.toMatchObject({ _tag: "RpcClientError" });
    expect(offered).toEqual(["One.", "Elsewhere."]);
    const next = api.send(thread, { text: "Three." });
    await vi.waitFor(() => expect(offered).toContain("Three."));
    answers[2]!.resolve({ queued: true });
    expect(await next).toEqual({ queued: true });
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

  it("gives the app the stops, fresh sessions and resumes it takes, and Gram's server none of them", async () => {
    const server = serverApi();
    const stops: ShellThreadCall[] = [];
    const freshes: ShellFreshSession[] = [];
    const resumes: ShellThreadCall[] = [];
    const api = carryMessages(server.api, {
      send: async () => undefined,
      stop: async (call) => (stops.push(call), true),
      fresh: async (call) => (freshes.push(call), true),
      resume: async (call) => (resumes.push(call), true),
    });
    await api.interrupt(thread);
    await api.resumeAfterMachineLost(thread);
    await api.orchestratorHandoff(workspace);
    await api.orchestratorHandoff(workspace, { checkpoint: false, model });
    await api.startFreshOn(thread, model);
    expect(stops).toEqual([{ threadId: thread }]);
    expect(resumes).toEqual([{ threadId: thread }]);
    expect(freshes).toEqual([
      { threadId: thread, checkpoint: true },
      {
        threadId: thread,
        checkpoint: false,
        model: picked,
      },
      { threadId: thread, model: picked },
    ]);
    for (const call of [
      server.interrupt,
      server.resumeAfterMachineLost,
      server.orchestratorHandoff,
      server.startFreshOn,
    ])
      expect(call).not.toHaveBeenCalled();
  });

  it("leaves to Gram's server the stops, fresh sessions and resumes the app leaves, or offers none for", async () => {
    const left = serverApi();
    const leaves = vi.fn(async (): Promise<true | undefined> => undefined);
    const api = carryMessages(left.api, {
      send: async () => undefined,
      stop: leaves,
      fresh: leaves,
      resume: leaves,
    });
    await api.interrupt(thread);
    await api.resumeAfterMachineLost(thread);
    await api.orchestratorHandoff(workspace, { checkpoint: false });
    await api.startFreshOn(thread, model);
    expect(leaves).toHaveBeenCalledTimes(4);
    expect(left.interrupt).toHaveBeenCalledWith(thread);
    expect(left.resumeAfterMachineLost).toHaveBeenCalledWith(thread);
    expect(left.orchestratorHandoff).toHaveBeenCalledWith(workspace, { checkpoint: false });
    expect(left.startFreshOn).toHaveBeenCalledWith(thread, model);
    // An app that carries messages alone leaves every other call to Gram's server.
    const alone = serverApi();
    const plain = carryMessages(alone.api, { send: async () => undefined });
    await plain.interrupt(thread);
    await plain.orchestratorHandoff(workspace);
    expect(alone.interrupt).toHaveBeenCalledWith(thread);
    expect(alone.orchestratorHandoff).toHaveBeenCalledWith(workspace);
  });

  it("gives the person the app's refusal of a stop, and stops nothing on Gram's server", async () => {
    const server = serverApi();
    const api = carryMessages(server.api, {
      send: async () => undefined,
      stop: async () => {
        throw new Error("Only people who may use this agent stop it.");
      },
    });
    await expect(api.interrupt(thread)).rejects.toThrow(
      "Only people who may use this agent stop it.",
    );
    expect(server.interrupt).not.toHaveBeenCalled();
  });
});
