import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Proc } from "./proc.ts";
import { prProvenance } from "./pr-provenance.ts";

/** `prProvenance` of acme/app#7 with `gh api graphql` answering `data`. */
const read = (data: unknown, status = 0) =>
  prProvenance("/synthetic", "acme/app", 7).pipe(
    Effect.provideService(Proc, {
      run: () =>
        Effect.succeed({ status, stdout: JSON.stringify({ data }), stderr: "", truncated: false }),
    }),
  );

const pr = (overrides: Record<string, unknown> = {}) => ({
  viewer: { login: "synthetic-user" },
  repository: {
    pullRequest: {
      isCrossRepository: false,
      headRepository: { nameWithOwner: "acme/app" },
      author: { __typename: "User", login: "synthetic-user" },
      ...overrides,
    },
  },
});

describe("prProvenance", () => {
  it.effect("reads the viewer, the author by GitHub's type, and a same-repository head", () =>
    Effect.gen(function* () {
      expect(yield* read(pr())).toEqual({
        viewer: "synthetic-user",
        author: { login: "synthetic-user", kind: "User" },
        sameRepo: true,
      });
      expect(
        (yield* read(pr({ author: { __typename: "Bot", login: "renovate" } })))?.author,
      ).toEqual({ login: "renovate", kind: "Bot" });
    }),
  );

  it.effect("takes no other actor for a user or a bot, whatever its login says", () =>
    Effect.gen(function* () {
      for (const author of [
        { __typename: "Mannequin", login: "renovate[bot]" },
        { __typename: "EnterpriseUserAccount", login: "app/renovate" },
        { login: "x[bot]" },
      ])
        expect((yield* read(pr({ author })))?.author.kind, author.login).toBe("other");
    }),
  );

  it.effect("reads a head as the repository's own only when GitHub says so plainly", () =>
    Effect.gen(function* () {
      for (const overrides of [
        { isCrossRepository: true },
        { isCrossRepository: undefined },
        { isCrossRepository: "false" },
        { headRepository: { nameWithOwner: "fork-owner/app" } },
        { headRepository: null },
      ])
        expect((yield* read(pr(overrides)))?.sameRepo, JSON.stringify(overrides)).toBe(false);
    }),
  );

  it.effect("is unknown when the viewer, the author or the read itself is missing", () =>
    Effect.gen(function* () {
      expect(yield* read({ ...pr(), viewer: null })).toBeUndefined();
      expect(yield* read(pr({ author: null }))).toBeUndefined();
      expect(yield* read(pr(), 1)).toBeUndefined();
      expect(yield* read(null)).toBeUndefined();
    }),
  );
});
