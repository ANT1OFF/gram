import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import { ActingPerson } from "../embedding/person.ts";
import { ActingInWindow, WINDOW_REFUSAL } from "../rpc/window-reach.ts";
import { reachRefusal } from "./answer-reach.ts";

const asked = (decision: "allow" | "deny", window: boolean) =>
  Effect.runSync(
    reachRefusal("lasting", decision).pipe(
      Effect.provideService(ActingPerson, "user-ada"),
      Effect.provideService(ActingInWindow, window),
    ),
  );

describe("a card whose approval sets up what lasts", () => {
  test("is approved by anyone who may answer it but a window's sign-in, which may decline it", () => {
    expect(asked("allow", true)).toBe(WINDOW_REFUSAL);
    expect(asked("deny", true)).toBeUndefined();
    expect(asked("allow", false)).toBeUndefined();
  });
});
