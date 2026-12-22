// @vitest-environment happy-dom
import { applySettingsPatch, DEFAULT_SETTINGS, type SettingsPatch } from "@gram/contracts";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it } from "vitest";

import { ApiProvider } from "@/api/context";
import type { Api } from "@/api/types";
import { useServerSettings } from "@/settings-sync/store";

import { useLooksGood, useSetLooksGood } from "./work-review";

// "Looks good" shows at once, and a save that fails takes back only what it was for.

beforeEach(() => useServerSettings.setState({ settings: DEFAULT_SETTINGS }));

it("shows both of two said in a row, and drops only the one whose save fails", async () => {
  let stored = DEFAULT_SETTINGS;
  const first = Promise.withResolvers<void>();
  const api = {
    updateSettings: async (patch: SettingsPatch) => {
      if (patch.work?.looksGood?.key === "x/y#1 a") await first.promise;
      stored = applySettingsPatch(stored, patch);
      return stored;
    },
  } as unknown as Api;
  const { result } = renderHook(() => ({ good: useLooksGood(), set: useSetLooksGood() }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ApiProvider api={api}>{children}</ApiProvider>
    ),
  });
  let failing: Promise<void> | undefined;
  let kept: Promise<void> | undefined;
  act(() => {
    failing = result.current.set("x/y#1 a", true);
    kept = result.current.set("x/y#2 a", true);
  });
  expect([...result.current.good]).toEqual(["x/y#1 a", "x/y#2 a"]);

  first.reject(new Error("offline"));
  await act(async () => {
    await expect(failing).rejects.toThrow("offline");
    await kept;
  });
  expect([...result.current.good]).toEqual(["x/y#2 a"]);
  expect(stored.work?.looksGood).toEqual(["x/y#2 a"]);

  await act(() => result.current.set("x/y#2 a", false));
  expect(result.current.good.size).toBe(0);
});
