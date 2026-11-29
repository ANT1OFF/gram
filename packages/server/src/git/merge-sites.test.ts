import { describe, expect, it } from "@effect/vitest";
import { HostId, type Project, type Thread } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { cloneIdentityOf } from "../host/repos.ts";
import { checkoutForPr } from "./merge-sites.ts";

const MACHINE = HostId.make("m-0123456789abcdef01234567");

const project = (id: string, root: string, origin: string): Project =>
  ({
    id,
    root,
    name: id,
    originIdentity: cloneIdentityOf(origin)!,
    bookmarked: false,
  }) as unknown as Project;

describe("where Gram checks a PR a thread follows", () => {
  it.effect("finds a joined machine's extra checkout's project by the repo its clone names", () =>
    Effect.gen(function* () {
      const projects = [
        project("app", "/work/app", "https://github.com/acme/app.git"),
        project("lib", "/work/lib", "https://github.com/acme/lib.git"),
      ];
      const extra = {
        kind: "worktree" as const,
        path: "/home/invented/gram-host/worktrees/lib/feat-x",
        repoRoot: "/home/invented/gram-host/repos/github.com/acme/lib",
        branch: "feat/x",
        hostId: MACHINE,
        cloneIdentity: cloneIdentityOf("https://github.com/acme/lib.git")!,
      };
      const thread = {
        id: "t1",
        projectId: "app",
        checkout: { kind: "worktree", path: "/remote/app", hostId: MACHINE },
        extraCheckouts: [extra],
        boundPr: { repo: "acme/app", number: 1, monitor: false },
        extraPrs: [{ repo: "acme/lib", number: 5, monitor: false }],
      } as unknown as Thread;
      const store = { listProjects: Effect.succeed(projects) };
      expect(yield* checkoutForPr(store, thread, { repo: "acme/lib", number: 5 })).toEqual({
        checkout: extra,
        projectId: "lib",
      });
      // Two projects of one repo leave it unknown rather than guessed.
      const twice = [
        ...projects,
        project("lib-2", "/work/lib-2", "https://github.com/acme/lib.git"),
      ];
      expect(
        (yield* checkoutForPr({ listProjects: Effect.succeed(twice) }, thread, {
          repo: "acme/lib",
          number: 5,
        }))?.projectId,
      ).toBeUndefined();
    }),
  );
});
