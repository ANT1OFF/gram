// @vitest-environment happy-dom
import type { CompanionSetupEntry } from "@gram/contracts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useCompanionSetupRelay } from "./companion-setup-relay";
import { useCompanion } from "./companion-store";

const bridge = (isWindow: boolean, latest: readonly CompanionSetupEntry[] = []) => {
  let deliver: ((entry: CompanionSetupEntry) => void) | undefined;
  const shareSetup = vi.fn();
  Object.assign(window, {
    gram: {
      companion: {
        isWindow,
        shareSetup,
        onSetup: (callback: (entry: CompanionSetupEntry) => void) => {
          deliver = callback;
          return () => undefined;
        },
        latestSetup: () => Promise.resolve(latest),
      },
    },
  });
  return { shareSetup, deliver: (entry: CompanionSetupEntry) => deliver?.(entry) };
};

const kept = (skin: string) =>
  JSON.stringify({ state: { ...useCompanion.getState(), skin }, version: 2 });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "gram");
  localStorage.clear();
});

describe("the companion's setup across the desktop app's windows", () => {
  it("wears what the app's window chose, and hands on what Customize changes", async () => {
    const { shareSetup, deliver } = bridge(true);
    renderHook(() => useCompanionSetupRelay());
    await act(async () => deliver({ key: "gram.companion", value: kept("sprout") }));
    expect(useCompanion.getState().skin).toBe("sprout");
    expect(shareSetup).not.toHaveBeenCalled();

    act(() => useCompanion.getState().setSkin("beacon"));
    expect(shareSetup).toHaveBeenCalledWith(
      expect.objectContaining({ key: "gram.companion", value: expect.stringContaining("beacon") }),
    );
  });

  it("from the app's window, hands on its own setup when the shell carried none yet", async () => {
    localStorage.setItem("gram.companion", kept("gram"));
    const { shareSetup } = bridge(false);
    renderHook(() => useCompanionSetupRelay());
    await vi.waitFor(() =>
      expect(shareSetup).toHaveBeenCalledWith({ key: "gram.companion", value: kept("gram") }),
    );
  });
});
