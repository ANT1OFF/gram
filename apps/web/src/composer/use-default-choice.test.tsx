// @vitest-environment happy-dom
import type { AgentKind, ModelRef, ProfileId } from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { useDraftAgentChoice, useLocalDefaultChoice } from "./use-default-choice";
import { useModelsQuery } from "./models";

const models = (agent: AgentKind) => ({
  models: [
    { id: `${agent}-other`, displayName: "Other", supportsEffort: false },
    { id: `${agent}-default`, displayName: "CLI default", supportsEffort: false, isDefault: true },
  ],
});
const wrapper = (
  listModels: Api["listModels"],
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
) => {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ApiProvider api={{ listModels } as Api}>{children}</ApiProvider>
    </QueryClientProvider>
  );
};
afterEach(cleanup);

describe("new-thread local default discovery", () => {
  it.each(["claude", "codex"] as const)(
    "uses only usable %s's advertised default",
    async (available) => {
      const listModels = vi.fn(async (agent: AgentKind) => {
        if (agent !== available) throw new Error("Selected CLI is absent or signed out");
        return models(agent);
      });
      const { result } = renderHook(() => useDraftAgentChoice(undefined), {
        wrapper: wrapper(listModels),
      });
      await waitFor(() =>
        expect(result.current.choice).toEqual({
          agent: available,
          model: `${available}-default`,
          speed: "standard",
        }),
      );
      expect(result.current.discovering).toBe(false);
      expect(result.current.choice.profileId).toBeUndefined();
    },
  );

  it.each(["antigravity", "grok"] as const)(
    "falls back to %s's default once Claude Code and Codex list nothing",
    async (available) => {
      const listModels = vi.fn(async (agent: AgentKind) => {
        if (agent !== available) throw new Error("Selected CLI is absent or signed out");
        return models(agent);
      });
      const { result } = renderHook(() => useDraftAgentChoice(undefined), {
        wrapper: wrapper(listModels),
      });
      await waitFor(() =>
        expect(result.current.choice).toEqual({ agent: available, model: `${available}-default` }),
      );
      expect(result.current.discovering).toBe(false);
    },
  );

  it("asks no other agent while Claude Code lists a model", async () => {
    const listModels = vi.fn(async (agent: AgentKind) => models(agent));
    const { result } = renderHook(() => useLocalDefaultChoice(true), {
      wrapper: wrapper(listModels),
    });
    await waitFor(() => expect(result.current.choice.model).toBe("claude-default"));
    expect(listModels.mock.calls.map(([agent]) => agent).toSorted()).toEqual(["claude", "codex"]);
  });

  it("waits for both initial probes and retains the inferred harness after its auth discovery fails", async () => {
    let finishClaude!: (value: ReturnType<typeof models>) => void;
    let signedOut = false;
    const client = new QueryClient();
    const listModels = vi.fn((agent: AgentKind) =>
      agent === "claude"
        ? signedOut
          ? Promise.reject(new Error("Claude login expired"))
          : new Promise<ReturnType<typeof models>>((resolve) => {
              finishClaude = resolve;
            })
        : Promise.resolve(models(agent)),
    );
    const { result } = renderHook(
      () => {
        const draft = useDraftAgentChoice(undefined);
        // AgentFields keeps observing the selected harness after automatic inference finishes.
        useModelsQuery(draft.choice.agent, draft.choice.profileId, !draft.discovering);
        return draft;
      },
      {
        wrapper: wrapper(listModels, client),
      },
    );
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(result.current.discovering).toBe(true);
    expect(result.current.choice.model).toBe("");
    await act(async () => finishClaude(models("claude")));
    await waitFor(() => expect(result.current.choice.model).toBe("claude-default"));
    signedOut = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: ["models", "claude", null] });
    });
    await waitFor(() =>
      expect(client.getQueryState(["models", "claude", null])?.status).toBe("error"),
    );
    expect(result.current.choice.agent).toBe("claude");
    expect(result.current.choice.model).toBe("claude-default");
    expect(listModels).toHaveBeenCalledTimes(3);
  });

  it("never replaces a user choice with a late automatic discovery", async () => {
    let finishCodex!: (value: ReturnType<typeof models>) => void;
    const listModels = vi.fn((agent: AgentKind) =>
      agent === "codex"
        ? new Promise<ReturnType<typeof models>>((resolve) => {
            finishCodex = resolve;
          })
        : Promise.reject(new Error("Claude unavailable")),
    );
    const { result } = renderHook(() => useDraftAgentChoice(undefined), {
      wrapper: wrapper(listModels),
    });
    await waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    const selected = {
      agent: "claude",
      model: "saved-preview",
      profileId: "explicit" as ProfileId,
      variant: "high",
      speed: "fast",
    } as const;
    act(() => result.current.setChoice(selected));
    await act(async () => finishCodex(models("codex")));
    expect(result.current.choice).toEqual(selected);
    expect(result.current.discovering).toBe(false);
  });

  it.each(["claude", "codex"] as const)(
    "preserves saved %s without probing either provider",
    (agent) => {
      const listModels = vi.fn(async () => {
        throw new Error("Auth failure");
      });
      const saved: ModelRef = {
        agent,
        model: "saved",
        profileId: "explicit" as ProfileId,
        variant: "high",
      };
      const { result } = renderHook(() => useDraftAgentChoice(saved), {
        wrapper: wrapper(listModels),
      });
      expect(result.current.choice).toEqual(saved);
      expect(result.current.discovering).toBe(false);
      expect(listModels).not.toHaveBeenCalled();
    },
  );

  it("leaves the model empty when neither local harness offers models", async () => {
    const { result } = renderHook(() => useDraftAgentChoice(undefined), {
      wrapper: wrapper(async () => ({ models: [] })),
    });
    await waitFor(() => expect(result.current.discovering).toBe(false));
    expect(result.current.choice.model).toBe("");
  });

  it("displays Codex's automatic Settings choice without selecting a saved profile", async () => {
    const { result } = renderHook(() => useLocalDefaultChoice(true), {
      wrapper: wrapper(async (agent) => {
        if (agent === "claude") throw new Error("Claude absent");
        return models(agent);
      }),
    });
    await waitFor(() =>
      expect(result.current.choice).toEqual({
        agent: "codex",
        model: "codex-default",
        speed: "standard",
      }),
    );
  });
});

describe("new-thread draft on a default that follows a tier", () => {
  const efforts = ["low", "medium", "high", "xhigh"] as const;
  // Synthetic lists shaped like each CLI's: Claude's default is Opus, Codex lists Sol.
  const listed = (agent: AgentKind) => ({
    models:
      agent === "claude"
        ? [
            {
              id: "default",
              displayName: "Default",
              supportsEffort: true,
              efforts,
              isDefault: true,
              resolvedId: "claude-opus-5-5",
            },
            {
              id: "opus",
              displayName: "Opus",
              supportsEffort: true,
              efforts,
              resolvedId: "claude-opus-5-5",
            },
          ]
        : [{ id: "gpt-6.1-sol", displayName: "GPT-6.1-Sol", supportsEffort: true, efforts }],
  });

  it("waits on a cold cache for what it resolves to, not the CLI default", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const listModels = vi.fn(async (agent: AgentKind) => {
      await gate;
      return listed(agent);
    });
    const { result } = renderHook(() => useDraftAgentChoice({ tier: "scoped" }), {
      wrapper: wrapper(listModels),
    });
    expect(result.current.discovering).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(result.current.discovering).toBe(false));
    expect(result.current.choice).toEqual({
      agent: "codex",
      model: "gpt-6.1-sol",
      variant: "medium",
      speed: "standard",
    });
  });

  it("keeps the slot's own effort, and falls back to discovery only when nothing fills the tier", async () => {
    const listModels = vi.fn(async (agent: AgentKind) => listed(agent));
    const lead = renderHook(() => useDraftAgentChoice({ tier: "lead", variant: "low" }), {
      wrapper: wrapper(listModels),
    });
    await waitFor(() =>
      expect(lead.result.current.choice).toEqual({
        agent: "claude",
        model: "opus",
        variant: "low",
        speed: "standard",
      }),
    );
    lead.unmount();
    const top = renderHook(() => useDraftAgentChoice({ tier: "top" }), {
      wrapper: wrapper(listModels),
    });
    await waitFor(() => expect(top.result.current.discovering).toBe(false));
    expect(top.result.current.choice).toMatchObject({ agent: "claude", model: "default" });
  });

  it("keeps a choice the user made while it resolved", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const listModels = vi.fn(async (agent: AgentKind) => {
      await gate;
      return listed(agent);
    });
    const { result } = renderHook(() => useDraftAgentChoice({ tier: "scoped" }), {
      wrapper: wrapper(listModels),
    });
    const mine = { agent: "claude", model: "opus", speed: "standard" } as const;
    act(() => result.current.setChoice(mine));
    await act(async () => finish());
    await waitFor(() => expect(listModels).toHaveBeenCalled());
    expect(result.current.choice).toEqual(mine);
  });
});

/** Claude lists only Opus, and Codex nothing: no Top tier, and "huge" isn't one. */
const opusOnly = (agent: AgentKind) => ({
  models:
    agent === "claude"
      ? [
          {
            id: "opus",
            displayName: "Opus",
            supportsEffort: false,
            isDefault: true,
            resolvedId: "claude-opus-5-5",
          },
        ]
      : [],
});

describe("new-thread draft on a default that can't run here", () => {
  it.each([
    [{ tier: "top" } as const, "nothing here fills the Top tier"],
    [{ tier: "huge" } as const, "only a newer version of Gram knows"],
  ])("falls back to discovery for %o and says why", async (saved, why) => {
    const listModels = vi.fn(async (agent: AgentKind) => opusOnly(agent));
    const { result } = renderHook(() => useDraftAgentChoice(saved), {
      wrapper: wrapper(listModels),
    });
    await waitFor(() => expect(result.current.discovering).toBe(false));
    expect(result.current.choice).toMatchObject({ agent: "claude", model: "opus" });
    expect(result.current.unavailable).toContain(why);
  });

  it("says nothing for a pinned default", async () => {
    const listModels = vi.fn(async (agent: AgentKind) => opusOnly(agent));
    const { result } = renderHook(() => useDraftAgentChoice({ agent: "claude", model: "opus" }), {
      wrapper: wrapper(listModels),
    });
    expect(result.current.unavailable).toBeUndefined();
    expect(listModels).not.toHaveBeenCalled();
  });
});
