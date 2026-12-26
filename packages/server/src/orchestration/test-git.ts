import { afterAll } from "@effect/vitest";
import { PrLive, Proc, ProcLive, ToolsLive } from "@gram/git";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, removeDir, tempDir } from "../git/test-repo.ts";
import { gitPlatformTest } from "../git/platform.ts";
import { PrReviews } from "../git/review.ts";
import { OpenPrs } from "../github/open-prs.ts";
import { fakeGh } from "./test-gh.ts";
import type { World } from "./test-harness.ts";

let template: string | undefined;
afterAll(() => {
  if (template !== undefined) removeDir(template);
  template = undefined;
});

/** Build the initial commit once per file. Each world owns its index, refs and working tree. */
export const worldRepo = (dir: string) => {
  if (template === undefined) {
    template = tempDir();
    makeRepo(template);
  }
  const repo = join(dir, "repo");
  cpSync(join(template, "repo"), repo, { recursive: true, errorOnExist: true, force: false });
  return repo;
};

/** How many processes a world's server runs now, and has started. */
export const gitActivity = { running: 0, started: 0 };

const readsOrigin = (args: ReadonlyArray<string>) =>
  (args.length === 3 && args.join(" ") === "config --get remote.origin.url") ||
  ["remote get-url --all origin", "remote get-url --push --all origin"].includes(args.join(" "));

/** Real processes, counted; a repository without an origin answers the world's. */
export const countedProc = (world: World) =>
  Layer.effect(
    Proc,
    Effect.gen(function* () {
      const proc = yield* Proc;
      return {
        run: (bin, args, options) =>
          Effect.suspend(() => {
            gitActivity.running++;
            gitActivity.started++;
            return proc.run(bin, args, options);
          }).pipe(
            Effect.map((out) =>
              bin === "git" && readsOrigin(args) && out.status !== 0
                ? {
                    ...out,
                    status: 0,
                    stdout: `${world.origin ?? "https://github.com/acme/app.git"}\n`,
                  }
                : out,
            ),
            Effect.ensuring(Effect.sync(() => void gitActivity.running--)),
          ),
      };
    }),
  ).pipe(Layer.provide(ProcLive));

/** `gh` for the PR tools and the merge loop: the world's fake, or the real one when it is relayed. */
export const ghOf = (world: World) => (world.relayed === true ? countedProc(world) : fakeGh(world));

/**
 * The git services as the app runs them: the real `gh`, whose reads feed the real badges, open PRs
 * and reviews, looked at again every second. For a test that gives `gh` a relay to go through.
 */
export const relayedGit = (world: World) =>
  gitPlatformTest({
    proc: countedProc(world),
    pr: PrLive,
    prReviews: PrReviews.layer,
    openPrs: OpenPrs.layer,
    tools: ToolsLive,
    config: { sweepInterval: Duration.seconds(1) },
  });
