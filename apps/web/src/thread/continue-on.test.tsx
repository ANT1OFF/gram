// @vitest-environment happy-dom
import type { ThreadError, ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithApi } from "@/panels/test-utils";

import {
  anotherProviderHelps,
  CONTINUE_TEXT,
  continueTarget,
  ContinueOnOffered,
} from "./continue-on";
import type { SwitchTarget } from "./use-switch-offer";

const row = (id: string, isDefault = false) =>
  ({ id, displayName: id, isDefault, supportsEffort: false, efforts: [], speeds: [] }) as never;
const codex: SwitchTarget = {
  offer: { offered: true, to: "codex", fresh: "A gateway account." },
  models: [row("gpt-a", true), row("gpt-b")],
};
const grok: SwitchTarget = { offer: { offered: true, to: "grok" }, models: [row("grok-a", true)] };

const api = { startFreshOn: vi.fn(), switchAgent: vi.fn(), send: vi.fn() };

const T = "t-stopped" as ThreadId;
const claude = { model: { agent: "claude" as const, model: "opus" } };
const failure = (over: Partial<ThreadError>): ThreadError => ({
  kind: "unknown",
  retryable: false,
  text: "",
  at: 1,
  ...over,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("continuing on another provider", () => {
  it("is offered where its own provider is the trouble, a refusal included", () => {
    for (const error of [
      failure({ kind: "rateLimit" }),
      failure({ kind: "network", retryable: true }),
      failure({ kind: "modelUnavailable", httpStatus: 404 }),
      failure({ kind: "costGuard", code: "billing_error" }),
      failure({ code: "cyberPolicy" }),
      failure({ httpStatus: 500, retryable: true }),
    ])
      expect(anotherProviderHelps(error)).toBe(true);
    // A spend cap counts every model, and a crash isn't the provider's.
    expect(anotherProviderHelps(failure({ kind: "costGuard", httpStatus: 402 }))).toBe(false);
    expect(anotherProviderHelps(failure({ kind: "auth" }))).toBe(false);
    expect(anotherProviderHelps(failure({ retryable: true }))).toBe(false);
  });

  it("goes to the thread's own backup before the first agent offered", () => {
    expect(continueTarget(claude, [codex, grok])).toEqual({
      model: { agent: "codex", model: "gpt-a" },
      fresh: true,
    });
    const fallbacks = [
      { model: "sonnet" },
      { agent: "grok" as const, model: "grok-a", effort: "high" as const },
    ];
    expect(
      continueTarget({ ...claude, profile: { charter: "", fallbacks } }, [codex, grok]),
    ).toEqual({ model: { agent: "grok", model: "grok-a", variant: "high" }, fresh: false });
  });

  it("goes nowhere the thread may not, or that can't take it now", () => {
    const profile = { charter: "", models: ["opus"] };
    expect(continueTarget({ ...claude, profile }, [codex])).toBeUndefined();
    const refused = { ...codex, offer: { ...codex.offer, refusal: "Signed out." } };
    expect(continueTarget(claude, [refused])).toBeUndefined();
  });

  it("moves the thread and has it go on in one press", async () => {
    renderWithApi(<ContinueOnOffered thread={{ id: T, ...claude }} offers={[codex]} />, api);
    fireEvent.click(screen.getByRole("button", { name: "Continue on Codex" }));
    await waitFor(() => expect(api.send).toHaveBeenCalledWith(T, { text: CONTINUE_TEXT }));
    expect(api.startFreshOn).toHaveBeenCalledWith(T, { agent: "codex", model: "gpt-a" });
    expect(api.switchAgent).not.toHaveBeenCalled();
  });

  it("sends nothing where the move was refused, and says why", async () => {
    api.startFreshOn.mockRejectedValueOnce(new Error("Answer the open approval first."));
    renderWithApi(<ContinueOnOffered thread={{ id: T, ...claude }} offers={[codex]} />, api);
    fireEvent.click(screen.getByRole("button", { name: "Continue on Codex" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Answer the open approval");
    expect(api.send).not.toHaveBeenCalled();
  });
});
