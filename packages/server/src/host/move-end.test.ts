// Which branch a move up from this computer names to the machines' provider: only one Gram made
// for the worker, never one it may not own (a fork's pull request head, a main checkout, a branch
// that was there before), so the provider never grants a branch on Gram's word that isn't the
// worker's.
import { describe, expect, it } from "@effect/vitest";
import type { Checkout } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { type MoveEnd, upHandOverOf } from "./move-end.ts";
import { cloneIdentityOf } from "./repos.ts";

const TIP = "a".repeat(40);
const here = { remoteTip: () => Effect.succeed(TIP) } as unknown as MoveEnd;
const made: Checkout = {
  kind: "worktree",
  path: "/repos/shop/.worktrees/feat-cart",
  branch: "feat/cart",
  base: "main",
  repoRoot: "/repos/shop",
  cloneIdentity: cloneIdentityOf("https://github.com/acme/shop.git")!,
};

describe("the branch a move up names", () => {
  it.effect("is the one Gram made for the worker, at the remote's tip", () =>
    Effect.gen(function* () {
      expect(yield* upHandOverOf(here, made, "this computer")).toEqual({
        machine: "this computer",
        up: true,
        branches: [{ repository: "github.com/acme/shop", branch: "feat/cart", head: TIP }],
      });
    }),
  );

  it.effect("is never an untrusted folder's, a main checkout's or a branch Gram didn't make", () =>
    Effect.gen(function* () {
      const { base: _none, ...reused } = made;
      for (const folder of [
        { ...made, untrusted: true },
        { ...made, kind: "main" as const },
        reused,
      ])
        expect(yield* upHandOverOf(here, folder, "this computer")).toBeUndefined();
      // Nor one never pushed: no machine owns it, so the new machine makes it as its own.
      const unpushed = { remoteTip: () => Effect.succeed(undefined) } as unknown as MoveEnd;
      expect(yield* upHandOverOf(unpushed, made, "this computer")).toBeUndefined();
    }),
  );
});
