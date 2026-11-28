// A deployment that can't merge (GRAM_MERGE_UNAVAILABLE): the merge tools refuse up front, before
// any card or call to GitHub, and say why; dropping an intent still works.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { hasGit } from "../git/test-repo.ts";
import { badge, current, ghCalls, liveThread, NoMergeTestLayer } from "./pr-tools-kit.ts";

describe.skipIf(!hasGit)("merging where the deployment can't merge", () => {
  it.live("refuses merge_when_ready and set_auto_merge before asking or reaching GitHub", () =>
    Effect.gen(function* () {
      const { hosted, transport } = yield* liveThread;
      current.badge = badge({ title: "Fix login" });
      yield* hosted("pr_bind").run({});
      ghCalls.length = 0;
      for (const name of ["merge_when_ready", "set_auto_merge"]) {
        const refused = yield* Effect.flip(transport(name).run({}));
        expect(refused.message, name).toContain("Merging isn't available here");
        expect(refused.message, name).toContain("its GitHub route refuses merges");
      }
      expect(ghCalls.filter((call) => call[2] === "merge")).toEqual([]);
      const off = yield* Effect.result(transport("merge_when_ready").run({ enabled: false }));
      const said = off._tag === "Failure" ? off.failure.message : "";
      expect(said).not.toContain("Merging isn't available");
    }).pipe(Effect.scoped, Effect.provide(NoMergeTestLayer)),
  );
});
