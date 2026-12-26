import { afterEach, describe, expect, it } from "vitest";

import { createMockApi } from "./mock";
import { MOCK_AGENTS_KEY } from "./mock-overrides";

afterEach(() => sessionStorage.clear());

describe("MockApi gateways", () => {
  it("keeps keys in the macOS Keychain", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    expect(await api.vaultInfo()).toEqual({
      kind: "keychain",
      persisted: true,
      label: "the macOS Keychain",
    });
  });

  it("registers only the agents the session flag names and ignores unknown entries", async () => {
    sessionStorage.setItem(MOCK_AGENTS_KEY, "claude,invented-unknown");
    const api = createMockApi({ speed: 0, autoplay: false });
    await expect(api.listModels("claude")).resolves.toBeTruthy();
    await expect(api.listModels("codex")).rejects.toMatchObject({ _tag: "AgentUnavailable" });
    sessionStorage.setItem(MOCK_AGENTS_KEY, "codex");
    const codexOnly = createMockApi({ speed: 0, autoplay: false });
    await expect(codexOnly.listModels("codex")).resolves.toBeTruthy();
    await expect(codexOnly.listModels("claude")).rejects.toMatchObject({
      _tag: "AgentUnavailable",
    });
  });
});
