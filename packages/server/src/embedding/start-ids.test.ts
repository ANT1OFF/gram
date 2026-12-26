import { expect, it } from "vitest";
import { threadIdOfStart } from "./thread-starts.ts";

// A host works out this id itself, to find a thread whose start it never heard back from.
it("gives a start's thread the same id in every version", () => {
  expect(threadIdOfStart("ann", "start-1")).toBe("76ccd910-794e-46b7-8b0f-bb9614551f55");
});
