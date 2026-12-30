import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ASKED_UNKNOWN_MS, makeAsking } from "./gate-asking.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const world = () => {
  const requests = new Map<string, "running" | "over">();
  return { requests, asking: makeAsking((id) => requests.get(id)) };
};

it("says so as the person is asked, whoever comes first", async () => {
  const { asking, requests } = world();
  const early = asking.asked("r1");
  requests.set("r1", "running");
  asking.starts("r1");
  expect(await early).toBe(true);
  expect(await asking.asked("r1")).toBe(true);
});

it("says no once the request is over with nobody asked, and of one that was", async () => {
  const { asking, requests } = world();
  requests.set("r1", "running");
  const waits = asking.asked("r1");
  await vi.advanceTimersByTimeAsync(ASKED_UNKNOWN_MS * 3);
  requests.set("r1", "over");
  asking.over("r1");
  expect(await waits).toBe(false);
  expect(await asking.asked("r1")).toBe(false);
});

it("doesn't wait for a request that never comes, or for a server that left", async () => {
  const { asking } = world();
  const never = asking.asked("r1");
  await vi.advanceTimersByTimeAsync(ASKED_UNKNOWN_MS);
  expect(await never).toBe(false);
  const gone = new AbortController();
  const left = asking.asked("r2", gone.signal);
  gone.abort();
  expect(await left).toBe(false);
});
