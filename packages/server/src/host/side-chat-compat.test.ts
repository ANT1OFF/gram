import { describe, expect, it } from "vitest";
import type { ThreadId } from "@gram/contracts";
import type { HostFeature, HostSessionOpen } from "@gram/contracts/host";
import { HOST_FEATURES } from "./host-features.ts";
import { HOST_SIDE_CHATS_MISSING, openRefusal } from "./session-gates.ts";

const hello = (features: ReadonlyArray<HostFeature>) =>
  ({ capabilities: [], features }) as unknown as Parameters<typeof openRefusal>[0];
const open = (readOnly?: boolean): HostSessionOpen => ({
  handle: "h",
  agent: "claude",
  threadId: "side-1" as ThreadId,
  cwd: "/work",
  ...(readOnly === undefined ? {} : { readOnly, sideOf: "t" as ThreadId }),
});
const older = HOST_FEATURES.filter((feature) => feature !== "read-only-sessions");

describe("a side chat on a joined machine", () => {
  it("is refused by a host that would drop its limits, and opens on one that keeps them", () => {
    expect(openRefusal(hello(older), open(true))).toBe(HOST_SIDE_CHATS_MISSING);
    expect(openRefusal(hello(HOST_FEATURES), open(true))).toBeUndefined();
    expect(openRefusal(hello(older), open())).toBeUndefined();
  });
});
