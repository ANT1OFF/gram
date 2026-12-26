import type { MessageId, ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { createMockApi } from "./mock";

const newApi = () => createMockApi({ speed: 0, autoplay: false });
const T_DEPS = "t-deps" as ThreadId;

describe("MockApi fork and search", () => {
  it("refuses a fork point without agent ids and an unknown message", async () => {
    const api = newApi();
    await expect(api.forkThread(T_DEPS, { fromMessageId: "m-d1" as MessageId })).rejects.toThrow(
      "InvalidState",
    );
    await expect(api.forkThread(T_DEPS, { fromMessageId: "nope" as MessageId })).rejects.toThrow(
      "NotFound",
    );
    const whole = await api.forkThread("t-dark" as ThreadId);
    expect((await api.searchThreads("localStorage", { threadId: whole.id })).hits).toHaveLength(1);
  });
});
