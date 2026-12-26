import * as os from "node:os";
import {
  GitError,
  InvalidState,
  type AssignedIssue,
  type GhReach,
  type StartFromItem,
} from "@gram/contracts";
import {
  assignedIssues,
  currentGhCaller,
  issueOrPr,
  originOwnerRepo,
  Proc,
  searchIssues,
  Tools,
  type IssueOrPr,
} from "@gram/git";
import * as Effect from "effect/Effect";
import { githubRelayed } from "../embedding/github-relay.ts";
import { resolveFolder } from "../fs/folders.ts";
import { ThreadStore } from "../persistence/thread-store.ts";
import type { Handlers } from "../rpc/handlers/common.ts";

const REUSE_ASSIGNED_ISSUES_MS = 60_000;

const toItem = ({ body: _body, ...item }: IssueOrPr): StartFromItem => item;

/**
 * `startFrom.search`, `startFrom.issue` and `issues.assigned`: issues and PRs read through the
 * user's own `gh` login, which Gram never stores or asks for. Without `gh`, or signed out, each says
 * so (`gh`) and lists nothing, rather than failing: branches still work without it. Start from
 * reads only the project's own repository, so a call can't use this server's login to read
 * another repository's issues.
 */
export const startFromHandlers = Effect.gen(function* () {
  const tools = yield* Tools;
  const proc = yield* Proc;
  const store = yield* ThreadStore;
  const provide = Effect.provideService(Proc, proc);
  let assigned: { at: number; issues: ReadonlyArray<AssignedIssue> } | undefined;

  const reach: Effect.Effect<GhReach> = Effect.gen(function* () {
    if (githubRelayed() && (yield* currentGhCaller) === "")
      return (yield* tools.present("gh")) ? "signedOut" : "missing";
    if (yield* tools.ghReady) return "ready";
    return (yield* tools.present("gh")) ? "signedOut" : "missing";
  });

  const projectsByRepo = Effect.gen(function* () {
    const byRepo = new Map<string, string>();
    for (const project of yield* store.listProjects) {
      const origin = yield* provide(originOwnerRepo(project.root));
      if (origin !== undefined && !byRepo.has(origin.toLowerCase())) {
        byRepo.set(origin.toLowerCase(), project.root);
      }
    }
    return byRepo;
  });

  return {
    "startFrom.search": ({ projectRoot, query, repo, number }) =>
      Effect.gen(function* () {
        const gh = yield* reach;
        if (gh !== "ready") return { gh, items: [] };
        const root = yield* resolveFolder(projectRoot);
        const origin = yield* provide(originOwnerRepo(root));
        if (origin === undefined) return { gh, items: [] };
        const none = { gh, items: [], origin };
        if (repo !== undefined && repo.toLowerCase() !== origin.toLowerCase()) return none;
        const target = origin;
        if (number !== undefined) {
          const found = yield* provide(issueOrPr(root, target, number)).pipe(
            Effect.map((item) => [toItem(item)]),
            Effect.catchTag("IssueReadError", (e) =>
              e.notFound ? Effect.succeed([]) : Effect.fail(new GitError({ message: e.message })),
            ),
          );
          return { ...none, items: found };
        }
        const items = yield* provide(searchIssues(root, target, query)).pipe(
          Effect.mapError((e) => new GitError({ message: e.message })),
        );
        return { ...none, items: items.map(toItem) };
      }),
    "startFrom.issue": ({ projectRoot, repo, number }) =>
      Effect.gen(function* () {
        const root = yield* resolveFolder(projectRoot);
        const origin = yield* provide(originOwnerRepo(root));
        if (origin === undefined || origin.toLowerCase() !== repo.toLowerCase()) {
          return yield* new InvalidState({
            message: `${repo} isn't this project's repository on GitHub`,
          });
        }
        const found = yield* provide(issueOrPr(root, origin, number)).pipe(
          Effect.mapError((e) => new GitError({ message: e.message })),
        );
        if (found.kind !== "issue") {
          return yield* new InvalidState({ message: `${repo}#${number} is a pull request` });
        }
        return found;
      }),
    "issues.assigned": () =>
      Effect.gen(function* () {
        const gh = yield* reach;
        if (gh !== "ready") return { gh, issues: [] };
        const now = Date.now();
        if (assigned !== undefined && now - assigned.at < REUSE_ASSIGNED_ISSUES_MS) {
          return { gh, issues: assigned.issues };
        }
        const hits = yield* provide(assignedIssues(os.homedir())).pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (hits === undefined) return { gh, issues: assigned?.issues ?? [] };
        const byRepo = yield* projectsByRepo;
        const issues = hits.map((hit): AssignedIssue => {
          const projectRoot = byRepo.get(hit.repo.toLowerCase());
          return projectRoot === undefined ? hit : { ...hit, projectRoot };
        });
        assigned = { at: Date.now(), issues };
        return { gh, issues };
      }),
  } satisfies Partial<Handlers>;
});
