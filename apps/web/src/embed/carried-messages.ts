import type { ModelRef, ThreadId, UserInput, WorkspaceId } from "@gram/contracts";

import type { Api } from "@/api/types";

import type { ShellFreshSession, ShellMessage, ShellMessages } from "./contract";

const offered = (
  threadId: ThreadId,
  input: UserInput,
  mode: ShellMessage["mode"],
): ShellMessage | undefined =>
  input.notice !== undefined || input.origin !== undefined
    ? undefined
    : { threadId, text: input.text, mode, files: input.attachments?.length ?? 0 };

const offeredModel = (model: ModelRef): NonNullable<ShellFreshSession["model"]> => ({
  agent: model.agent,
  model: model.model,
  ...(model.profileId === undefined ? {} : { profileId: model.profileId }),
  ...(model.variant === undefined ? {} : { variant: model.variant }),
  ...(model.speed === undefined ? {} : { speed: model.speed }),
});

/**
 * The API with each message a person writes (`send`, `steer`), and each Stop, fresh session and
 * resume they ask for, offered to the embedding app first (`ShellContributions.messages`). One the
 * app takes goes no further; one it leaves goes to Gram's server as it would without the option.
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
  const interrupt: Api["interrupt"] = async (threadId) => {
    if ((await messages.stop?.({ threadId })) === undefined) await api.interrupt(threadId);
  };
  const resumeAfterMachineLost: Api["resumeAfterMachineLost"] = async (threadId) => {
    if ((await messages.resume?.({ threadId })) === undefined)
      await api.resumeAfterMachineLost(threadId);
  };
  const startFreshOn: Api["startFreshOn"] = async (threadId, model) => {
    const carried = await messages.fresh?.({ threadId, model: offeredModel(model) });
    if (carried === undefined) await api.startFreshOn(threadId, model);
  };
  const orchestratorThreadOf = async (workspaceId: WorkspaceId) =>
    (await api.listWorkspaces()).find((state) => state.workspace.id === workspaceId)?.workspace
      .orchestratorThreadId;
  const orchestratorHandoff: Api["orchestratorHandoff"] = async (workspaceId, options) => {
    const threadId = await orchestratorThreadOf(workspaceId);
    const carried =
      threadId === undefined
        ? undefined
        : await messages.fresh?.({
            threadId,
            checkpoint: options?.checkpoint !== false,
            ...(options?.model === undefined ? {} : { model: offeredModel(options.model) }),
          });
    if (carried === undefined) await api.orchestratorHandoff(workspaceId, options);
  };
  const carried = new Map<PropertyKey, unknown>([
    ["send", send],
    ["steer", steer],
    ...(messages.stop === undefined ? [] : [["interrupt", interrupt] as const]),
    ...(messages.resume === undefined
      ? []
      : [["resumeAfterMachineLost", resumeAfterMachineLost] as const]),
    ...(messages.fresh === undefined
      ? []
      : [
          ["startFreshOn", startFreshOn] as const,
          ["orchestratorHandoff", orchestratorHandoff] as const,
        ]),
  ]);
  return new Proxy(api, {
    get(target, key) {
      if (carried.has(key)) return carried.get(key);
      // oxlint-disable-next-line anti-slop/no-reflect-get -- a Proxy trap forwards through Reflect
      const value: unknown = Reflect.get(target, key, target);
      return value;
    },
  });
};
