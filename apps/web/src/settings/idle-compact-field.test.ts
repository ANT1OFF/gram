import { DEFAULT_CHARTER, idleCompactOf } from "@gram/contracts";
import { describe, expect, it } from "vitest";

import { withIdleCompact, withIdleCompactWorkers } from "./idle-compact-field";

describe("idle compaction setting", () => {
  it("is on for the orchestrator and waiting workers in a workspace that never set it", () => {
    expect(idleCompactOf(DEFAULT_CHARTER)).toEqual({
      enabled: true,
      kinds: ["orchestrator", "worker"],
    });
  });

  it("stores off explicitly and on as the default", () => {
    const off = withIdleCompact(DEFAULT_CHARTER, false);
    expect(off.idleAutoCompact).toBe(false);
    expect(withIdleCompact(off, true)).not.toHaveProperty("idleAutoCompact");
  });

  it("leaves workers out explicitly, and goes back to the default with them", () => {
    const alone = withIdleCompactWorkers(DEFAULT_CHARTER, false);
    expect(idleCompactOf(alone).kinds).toEqual(["orchestrator"]);
    expect(withIdleCompactWorkers(alone, true)).not.toHaveProperty("idleAutoCompactKinds");
  });
});
