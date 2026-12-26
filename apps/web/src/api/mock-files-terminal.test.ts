import type { ThreadId } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { createMockApi } from "./mock";
import { resolveInCheckout } from "./mock-files";

const ROOT = "/Users/dev/code/api";

describe("mock fs.list / fs.file", () => {
  it("resolves thread paths inside the checkout and rejects escapes", async () => {
    expect(resolveInCheckout("src/retry.ts", ROOT)).toBe(`${ROOT}/src/retry.ts`);
    expect(() => resolveInCheckout("../web/README.md", ROOT)).toThrow(
      "../web/README.md is outside this thread's folder",
    );
    const api = createMockApi({ speed: 0, autoplay: false });
    const threadId = "t-flaky" as ThreadId;
    await expect(api.fsList("src", { threadId })).resolves.toMatchObject({
      path: `${ROOT}/.worktrees/fix-flaky-retry/src`,
    });
    await expect(api.fsFile("/etc/hosts", { threadId })).rejects.toMatchObject({
      _tag: "InvalidState",
      message: "/etc/hosts is outside this thread's folder and not in its messages",
    });
    await expect(api.fsFile(`${ROOT}/src/retry.ts`)).rejects.toMatchObject({
      _tag: "InvalidState",
    });
  });
});
