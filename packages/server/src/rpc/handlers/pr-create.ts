import {
  mergesWhenReadyByDefault,
  InvalidState,
  ORCHESTRATOR_HAS_NO_PR,
  type BoundPr,
} from "@gram/contracts";
import { createPrWithReceipt, git, Proc, prDraftFromCommits } from "@gram/git";
import * as Effect from "effect/Effect";
import { actionGuard } from "../../embedding/guard.ts";
import { applyPrEdit, bindAsMain, mainBindRefusal } from "../../git/extra-prs.ts";
import { GitRefresh } from "../../git/platform.ts";
import { threadFolder } from "../../git/thread-pr.ts";
import { creationScope, type CreationScope } from "../../persistence/pr-creations.ts";
import { remoteRepoOf } from "../../git/worker-pr.ts";
import { ThreadStore } from "../../persistence/thread-store.ts";
import { ThreadRuntimes } from "../../runtime/thread-runtimes.ts";
import type { Handlers } from "./common.ts";

const workerRepo = (scope: CreationScope) =>
  Effect.gen(function* () {
    const head = yield* git(scope.checkout, ["symbolic-ref", "--quiet", "HEAD"]);
    if (
      head.status !== 0 ||
      head.truncated ||
      head.stdout.replace(/\r?\n$/, "") !== `refs/heads/${scope.branch}`
    )
      return undefined;
    const origin = yield* git(scope.checkout, ["remote", "get-url", "--all", "origin"]);
    if (origin.status !== 0 || origin.truncated) return undefined;
    const repo = remoteRepoOf(origin.stdout.replace(/\r?\n$/, ""));
    if (repo?.host !== "github.com" || repo.port !== (repo.transport === "ssh" ? "22" : "443"))
      return undefined;
    return `${repo.owner}/${repo.name}`.toLowerCase();
  }).pipe(Effect.orElseSucceed(() => undefined));

/** `pr.draft` and `pr.create`: open a PR for the thread's branch from the create-PR dialog. */
export const prCreateHandlers = Effect.gen(function* () {
  const store = yield* ThreadStore;
  const runtimes = yield* ThreadRuntimes;
  const proc = yield* Proc;
  const refreshes = yield* GitRefresh;
  const guard = yield* actionGuard;

  const threadAndFolder = (threadId: Parameters<typeof store.getThread>[0]) =>
    Effect.gen(function* () {
      const thread = yield* store.getThread(threadId);
      return { thread, cwd: yield* threadFolder(thread) };
    });

  return {
    "pr.draft": ({ threadId, base }) =>
      Effect.gen(function* () {
        const { thread, cwd } = yield* threadAndFolder(threadId);
        return yield* prDraftFromCommits(cwd, `origin/${base}`, thread.title).pipe(
          Effect.provideService(Proc, proc),
        );
      }),

    "pr.create": ({ threadId, title, body, base, draft }) =>
      Effect.gen(function* () {
        const { thread, cwd } = yield* threadAndFolder(threadId);
        if (thread.role === "orchestrator") {
          return yield* new InvalidState({ message: ORCHESTRATOR_HAS_NO_PR, threadId });
        }
        yield* guard(
          threadId,
          { action: "pr.open", initiator: "person", detail: { title, base, draft } },
          Effect.succeed({
            toolName: "pr.create",
            displayName: "Open pull request",
            description: `Open a pull request into ${base}: ${title}`,
            input: { title, base, draft },
          }),
        ).pipe(Effect.mapError((e) => new InvalidState({ message: e.message, threadId })));
        const scope = creationScope(thread);
        const before =
          scope === undefined
            ? undefined
            : yield* workerRepo(scope).pipe(Effect.provideService(Proc, proc));
        const optedIn =
          scope !== undefined &&
          before !== undefined &&
          (yield* store.getWorkspace(scope.workspace).pipe(
            Effect.map((w) => mergesWhenReadyByDefault(w.charter)),
            Effect.orElseSucceed(() => false),
          ));
        const startedAt = Date.now();
        const { created, unambiguous } = yield* createPrWithReceipt(cwd, {
          title,
          body,
          base,
          draft,
        }).pipe(
          Effect.provideService(Proc, proc),
          Effect.mapError((e) => new InvalidState({ message: e.message, threadId })),
        );
        if (
          unambiguous &&
          scope &&
          before === created.repo.toLowerCase() &&
          before === (yield* workerRepo(scope).pipe(Effect.provideService(Proc, proc)))
        )
          yield* store
            .recordPrCreation(scope, created, startedAt, optedIn)
            .pipe(
              Effect.catch(() =>
                Effect.logWarning(
                  "Could not record pull request creation. Automatic arming will be unavailable.",
                ),
              ),
            );
        const boundPr: BoundPr = { repo: created.repo, number: created.number, monitor: false };
        const edited = yield* applyPrEdit(
          runtimes.updateThread,
          threadId,
          bindAsMain((yield* store.listThreadsForClaims).threads, boundPr),
        );
        yield* refreshes.request(cwd, true, { expectChange: true });
        const refused = mainBindRefusal(edited, boundPr);
        if (refused !== undefined)
          return yield* new InvalidState({
            message: `Opened ${created.url}, but ${refused}`,
            threadId,
          });
        return created;
      }),
  } satisfies Partial<Handlers>;
});
