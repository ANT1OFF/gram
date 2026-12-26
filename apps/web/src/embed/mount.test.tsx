// @vitest-environment happy-dom
/* oxlint-disable anti-slop/no-module-mocking -- an API whose first read fails, to see its connection closed */
import { expect, test, vi } from "vitest";

import { mountGram } from "./mount";

const close = vi.hoisted(() => vi.fn());
vi.mock("@/api/context", async (original) => ({
  ...(await original<object>()),
  createApi: async () => ({
    getSettings: async () => Promise.reject(new Error("the server is starting")),
    close,
  }),
}));

test("a mount that fails closes its connection, and the next one may try", async () => {
  const element = document.createElement("div");
  for (const times of [1, 2]) {
    await expect(mountGram({ element })).rejects.toThrow("the server is starting");
    expect(close).toHaveBeenCalledTimes(times);
  }
});
