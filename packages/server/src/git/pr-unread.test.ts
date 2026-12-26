import { describe, expect, it } from "@effect/vitest";
import type { PrStatus, Thread } from "@gram/contracts";
import { Pr, PrLookupError } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { prUnreadText, whyPrUnknown } from "./pr-unread.ts";
import { testTools } from "./test-tools.ts";

const thread = {
  id: "thr_1",
  checkout: { kind: "local", path: "/nowhere", hostId: "local" },
} as unknown as Thread;

const why = (
  status: Effect.Effect<PrStatus | undefined, PrLookupError>,
  gh: "ready" | "signed-out" = "ready",
) =>
  whyPrUnknown(thread, { repo: "acme/app", number: 12 }).pipe(
    Effect.provide(
      Layer.merge(
        testTools({ git: true, gh, claude: false }),
        Layer.succeed(Pr, {
          status: () => status,
          checks: () => Effect.succeed([]),
          prime: () => Effect.void,
          seenChecks: () => Effect.succeed(undefined),
          detail: () => Effect.succeed({ available: false }),
        }),
      ),
    ),
  );

describe("why a pull request's state isn't known", () => {
  it.effect("says what GitHub, or the way to it, answered", () =>
    Effect.gen(function* () {
      const refused = Effect.fail(
        new PrLookupError({ message: "gh: this thread acts for nobody here.\n(HTTP 403)\n" }),
      );
      expect(yield* why(refused)).toBe(
        "its state on GitHub couldn't be read: gh: this thread acts for nobody here. (HTTP 403)",
      );
    }),
  );

  it.effect("tells a gh that can't be used from a pull request that isn't there", () =>
    Effect.gen(function* () {
      expect(yield* why(Effect.succeed(undefined), "signed-out")).toContain(
        "gh isn't installed, or isn't signed in",
      );
      expect(yield* why(Effect.succeed(undefined))).toContain("shows no such pull request");
    }),
  );

  it.effect("says so when it can be read and the first read just isn't in yet", () =>
    Effect.gen(function* () {
      expect(yield* why(Effect.succeed({ number: 12 } as PrStatus))).toContain("is reading it");
    }),
  );

  it("never repeats a credential, and stays one short line", () => {
    const text = prUnreadText({
      message: `fatal: https://x:hunter2secret@git.example.test/acme/app\n${"x".repeat(900)}`,
    });
    expect(text).not.toContain("hunter2secret");
    expect(text).not.toContain("\n");
    expect(text.length).toBeLessThan(360);
  });
});
