// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { dismissUnloaded, useUnloaded } from "@/stores/unloaded";

import { lazyPart } from "./lazy-part";
import { useOverlayPart } from "./overlay-part";

afterEach(() => {
  cleanup();
  dismissUnloaded();
});

const gone = () => new TypeError("Failed to fetch dynamically imported module");

it("takes the request back and offers a reload when the code is gone, and asks again next time", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(gone())
    .mockResolvedValue("body");
  const part = lazyPart(load);
  const close = vi.fn();
  const { result, rerender } = renderHook(({ open }) => useOverlayPart(part, open, close), {
    initialProps: { open: true },
  });
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(useUnloaded.getState().shown).toBe(true);
  rerender({ open: false });
  rerender({ open: true });
  await waitFor(() => expect(result.current).toBe("body"));
  expect(close).toHaveBeenCalledOnce();
  logged.mockRestore();
});

it("says nothing about a request the person called off before it failed", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const { promise, reject } = Promise.withResolvers<string>();
  const part = lazyPart(() => promise);
  const close = vi.fn();
  const { rerender } = renderHook(({ open }) => useOverlayPart(part, open, close), {
    initialProps: { open: true },
  });
  rerender({ open: false });
  await act(async () => {
    reject(gone());
    await promise.catch(() => {});
  });
  expect(close).not.toHaveBeenCalled();
  expect(useUnloaded.getState().shown).toBe(false);
  logged.mockRestore();
});
