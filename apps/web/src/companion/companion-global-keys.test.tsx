// @vitest-environment happy-dom
import type { CompanionGlobalKeys, DesktopBridge } from "@gram/contracts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCompanionGlobalKeys } from "./companion-global-keys";
import { DEFAULT_GLOBAL_KEYS, useCompanion } from "./companion-store";

const setGlobalKeys = vi.fn(async (_keys: CompanionGlobalKeys) => ({
  kind: "registered" as const,
  failed: [],
}));
const lastKeys = () => setGlobalKeys.mock.calls.at(-1)?.[0];

beforeEach(() => {
  setGlobalKeys.mockClear();
  Object.assign(window, {
    gram: { companion: { isWindow: false, setGlobalKeys } } as unknown as DesktopBridge,
  });
  act(() => useCompanion.getState().set(false));
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "gram");
});

describe("the companion's keys from any app", () => {
  it("takes no key while the companion is off, and only the person's keys while it is on", () => {
    renderHook(() => useCompanionGlobalKeys());
    expect(lastKeys()).toEqual({});

    act(() => useCompanion.getState().set(true));
    expect(lastKeys()).toEqual(DEFAULT_GLOBAL_KEYS);

    act(() => useCompanion.getState().set(false));
    expect(lastKeys()).toEqual({});
  });
});
