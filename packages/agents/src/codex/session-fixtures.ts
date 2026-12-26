import { ProfileId } from "@gram/contracts";
import type { ServerRequest } from "./protocol/ServerRequest.ts";

/** A gateway profile for the Codex session tests: synthetic, with no key behind it. */
export const profile = {
  id: ProfileId.make("litellm"),
  name: "LiteLLM",
  baseURL: "https://llm.example/v1",
  keyRef: "ref",
  models: [{ id: "gpt-5.5", name: "GPT-5.5", variants: ["low", "high"] as const }],
};

/** A model on that profile, as a thread is opened with it. */
export const gatewayModel = {
  agent: "codex" as const,
  model: "gpt-5.5",
  profileId: profile.id,
  variant: "high" as const,
};

export const manualTurn = {
  id: "manual-turn",
  clientTurnId: null,
  rootTurnId: null,
  items: [],
  itemsView: "full" as const,
  error: null,
  startedAt: 1,
};

/** Codex asking to run `command`, as it does under `untrusted`. */
export const commandRequest = (id: number, command: string, extra: Record<string, unknown> = {}) =>
  ({
    method: "item/commandExecution/requestApproval",
    id,
    params: {
      kind: "command",
      threadId: "thr_1",
      turnId: "turn_9",
      itemId: `call_${id}`,
      startedAtMs: 0,
      environmentId: "local",
      command: `/bin/zsh -lc '${command}'`,
      cwd: "/repo",
      commandActions: [{ type: "unknown", command }],
      proposedExecpolicyAmendment: command.split(" "),
      availableDecisions: [
        "accept",
        { acceptWithExecpolicyAmendment: { execpolicy_amendment: command.split(" ") } },
        "cancel",
      ],
      ...extra,
    },
  }) as unknown as ServerRequest;

/** Codex asking to apply a patch. */
export const patchRequest = (id: number) =>
  ({
    method: "item/fileChange/requestApproval",
    id,
    params: { threadId: "thr_1", turnId: "turn_9", itemId: `call_${id}`, startedAtMs: 0 },
  }) as unknown as ServerRequest;
