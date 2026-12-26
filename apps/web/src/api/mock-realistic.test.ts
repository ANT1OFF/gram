// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMockApi } from "./mock";

beforeEach(() => sessionStorage.clear());
afterEach(() => sessionStorage.clear());

describe("the realistic mock scenario", () => {
  it("leaves the seeded asks and workspaces alone without the flag", async () => {
    const api = createMockApi({ speed: 0, autoplay: false });
    expect(await api.listWorkspaces()).toEqual([]);
    expect(await api.startedRealistic()).toBeUndefined();
    expect(api.world.summary("t-question" as ThreadId).pendingRequests).toHaveLength(1);
  });
});
