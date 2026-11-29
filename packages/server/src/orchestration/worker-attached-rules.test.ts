import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as fs from "node:fs";
import * as nodePath from "node:path";
import { hasGit, run } from "../git/test-repo.ts";
import { GIT_HEAVY, openOrchestratorAcross, spawn } from "./test-harness.ts";
import { inServer } from "./service-kit.ts";

describe.skipIf(!hasGit)("a worker across repos", () => {
  it.effect(
    "opens with each other repo's rules, which its harness wouldn't load",
    () =>
      inServer((world) =>
        Effect.gen(function* () {
          const { session, other } = yield* openOrchestratorAcross(world);
          fs.writeFileSync(nodePath.join(other.root, "AGENTS.md"), "Say OTTER in warehouse.\n");
          run(other.root, "add", "AGENTS.md");
          run(other.root, "commit", "-qm", "rules");
          const across = yield* spawn(session, { feature: "mail-trigger", alsoIn: ["warehouse"] });
          const extra = across.thread.extraCheckouts![0]!.path;
          expect(across.session.options.instructions).toContain(
            `Rules for warehouse at ${extra}, from ${nodePath.join(extra, "AGENTS.md")}:\nSay OTTER in warehouse.\n(End of warehouse's rules.)`,
          );
          // Its own repo's rules are its harness's to load, so they aren't repeated.
          expect(across.session.options.instructions).not.toContain(`Rules for shop`);
        }),
      ),
    GIT_HEAVY,
  );
});
