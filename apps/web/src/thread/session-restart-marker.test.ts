import { expect, it } from "vitest";
import { sessionRestartLabel } from "./session-restart-marker";

const AT = Date.UTC(2026, 11, 21, 12, 32);
const UTC = { timeZone: "UTC" };

it("says a new session isn't the earlier conversation, and what it was given of it", () => {
  expect(sessionRestartLabel({ at: AT, conversationLost: "rebuilt" }, AT + 60_000, UTC)).toBe(
    "New session · the earlier conversation wasn't found · given its recent turns · 12:32",
  );
  expect(sessionRestartLabel({ at: AT, conversationLost: "empty" }, AT + 60_000, UTC)).toBe(
    "New session · the earlier conversation wasn't found · starts without it · 12:32",
  );
});
