import {
  type Checkout,
  claimsPr,
  hostOf,
  isLocalHost,
  LOCAL_HOST_ID,
  type Thread,
} from "@gram/contracts";
import { git, prHead, type Proc, readPrProvenance, samePath } from "@gram/git";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { tmpdir } from "node:os";
import { folderExists } from "../fs/folders.ts";
import { cloneUrlOf } from "../host/repos.ts";
import { redactedOneLine } from "./pr-unread.ts";
import { ThreadStore } from "../persistence/thread-store.ts";

const sameRepo = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/**
 * Why a PR is not this workspace's own, as `checkWorkerPr` says it: the machine reason, kept as is
 * for logs and tests. `explainOwnershipBlocker` says each one to a person and to the agent. A PR
 * another account opened reads `opened by <login>` (`openedBy`).
 */
export const OWNERSHIP_BLOCKERS = {
  noWorkspace: "the worker no longer belongs to a workspace",
  repoNotInWorkspace: "its repo is no longer one of the worker's workspace projects",
  otherRepo: "its repository no longer matches the requested PR",
  stateUnknown: "its open state could not be verified",
  fork: "its head is from another repository",
  authorUnknown: "its author could not be verified",
  headNotHere: "its head is not checked out in a worktree the worker holds here",
  headUnknown: "its head could not be verified",
  headMoved: "its head moved since the reviewed head was checked",
  projectsUnread: "the workspace's projects could not be read",
  prUnread: "the pull request could not be read",
  hostUnknown: "its host could not be read",
  timedOut: "its ownership check ran out of time",
  unverified: "its ownership could not be verified",
  otherThread: "another thread binds it",
} as const;

/** The blocker for a PR opened by `login`, an account other than the workspace's own. */
export const openedBy = (login: string) => `opened by ${login}`;

/** An ownership blocker in plain words (`reason`) and what an agent can do about it. */
export interface OwnershipExplanation {
  /** Finishes "Gram couldn't confirm this pull request is the worker's own: …". */
  readonly reason: string;
  /** What the worker can do so its next call goes through without the user. */
  readonly fix: string;
  /** The same, said to its orchestrator; `fix` when absent. */
  readonly orchestratorFix?: string;
  /** Once fixed, the PR is the worker's own and full auto covers it again. */
  readonly unblocks?: true;
}

const TRY_AGAIN = "Retry the ownership check; ask your orchestrator if it persists.";

const EXPLANATIONS: Record<string, OwnershipExplanation> = {
  [OWNERSHIP_BLOCKERS.noWorkspace]: {
    reason: "the worker no longer belongs to a workspace",
    fix: "Ask your orchestrator to start a worker in the repository's workspace.",
  },
  [OWNERSHIP_BLOCKERS.repoNotInWorkspace]: {
    reason: "its repository isn't one of the workspace's projects",
    fix: "Leave it to the user, or ask your orchestrator to add the repository to the workspace.",
    orchestratorFix: "Leave it to the user, or add the repository to the workspace.",
  },
  [OWNERSHIP_BLOCKERS.otherRepo]: {
    reason: "it is in another repository than the workspace project's",
    fix: TRY_AGAIN,
  },
  [OWNERSHIP_BLOCKERS.stateUnknown]: {
    reason: "GitHub didn't say whether it is open",
    fix: "Retry pr_status to verify that the PR is open.",
  },
  [OWNERSHIP_BLOCKERS.fork]: {
    reason: "it is from a fork, not a branch in the repository itself",
    fix: "Push the branch to the repository itself and open the pull request from there.",
    orchestratorFix:
      "Have the worker push the branch to the repository itself and open the pull request from there.",
    unblocks: true,
  },
  [OWNERSHIP_BLOCKERS.authorUnknown]: {
    reason:
      "Gram couldn't confirm that a GitHub user or bot opened it, or read which GitHub account gh runs as",
    fix: "Check that GitHub is reachable and gh is signed in, then retry; ask your orchestrator if it persists.",
  },
  [OWNERSHIP_BLOCKERS.headNotHere]: {
    reason: "its head commit isn't checked out in a worktree Gram gave the worker on this machine",
    fix: "CI on the head can satisfy the merge; to run Gram's own check, check that head out in the worktree Gram gave you and call again.",
    orchestratorFix:
      "CI on the head can satisfy the merge; to run Gram's own check, have the worker check that head out in the worktree Gram gave it.",
  },
  [OWNERSHIP_BLOCKERS.headUnknown]: {
    reason: "GitHub didn't say which commit its head is",
    fix: "Retry pr_status to read the PR's head commit.",
  },
  [OWNERSHIP_BLOCKERS.headMoved]: {
    reason: "its head moved after Gram checked it",
    fix: "Call again so Gram checks the new head.",
  },
  [OWNERSHIP_BLOCKERS.projectsUnread]: {
    reason: "Gram couldn't read the workspace's projects from its own records",
    fix: "Retry once; ask your orchestrator if it persists. read_app_logs has the failure.",
  },
  [OWNERSHIP_BLOCKERS.prUnread]: {
    reason: "Gram couldn't read the pull request on GitHub from the machine it runs on",
    fix: "Retry once; if GitHub or the way to it refuses again, tell your orchestrator what it said. gh working on your own machine doesn't change this.",
    orchestratorFix:
      "Retry once; if GitHub or the way to it refuses again, tell the user what it said. gh working on a worker's machine doesn't change this.",
  },
  [OWNERSHIP_BLOCKERS.hostUnknown]: {
    reason: "GitHub's answer didn't say which host the pull request is on",
    fix: TRY_AGAIN,
  },
  [OWNERSHIP_BLOCKERS.timedOut]: {
    reason: "the check didn't finish in time",
    fix: "Retry; ask your orchestrator if it persists.",
  },
  [OWNERSHIP_BLOCKERS.unverified]: {
    reason: "the check itself failed",
    fix: "Retry once; ask your orchestrator if it persists. read_app_logs has the failure.",
  },
  [OWNERSHIP_BLOCKERS.otherThread]: {
    reason: "another thread has it as its pull request, so it is that thread's to merge",
    fix: "Ask your orchestrator to merge it on the thread that holds this PR. Retry if that thread's claim has changed.",
    orchestratorFix:
      "Merge it on the thread that holds this PR. Retry if that thread's claim has changed.",
  },
};

/** A blocker `checkWorkerPr` returned, in plain words and with what an agent can do about it. */
export const explainOwnershipBlocker = (blocker: string): OwnershipExplanation => {
  const known = Object.hasOwn(EXPLANATIONS, blocker) ? EXPLANATIONS[blocker] : undefined;
  if (known !== undefined) return known;
  const state = /^it is (\w+)$/.exec(blocker)?.[1];
  if (state !== undefined)
    return {
      reason: `it is ${state}, not open`,
      fix: "There is nothing to merge; check it with pr_status.",
    };
  const author = /^opened by (\S+)$/.exec(blocker)?.[1];
  if (author !== undefined)
    return {
      reason: `it was opened by ${author}, not this workspace's GitHub account`,
      fix: "It isn't yours to merge: leave it to its author or the user.",
    };
  return { reason: blocker, fix: TRY_AGAIN };
};

/** What `audience` can do about the blocker, and what Gram then does (`act`) without asking. */
export const ownershipFix = (
  blocker: string,
  audience: "worker" | "orchestrator",
  act = "merge it",
): string => {
  const { fix, orchestratorFix, unblocks } = explainOwnershipBlocker(blocker);
  return `${audience === "orchestrator" ? (orchestratorFix ?? fix) : fix}${unblocks ? ` Gram can then ${act} without asking.` : ""}`;
};

/**
 * An ownership doubt at full autonomy is the agent's to resolve, never an approval request.
 * `detail` is what the failed read itself said, on one line and redacted, when a read failed.
 */
export const ownershipRefusalText = (
  blocker: string,
  audience: "worker" | "orchestrator",
  tool: string,
  detail?: string,
): string => {
  const explanation = explainOwnershipBlocker(blocker);
  const fix =
    audience === "orchestrator"
      ? (explanation.orchestratorFix ?? explanation.fix)
      : explanation.fix;
  return `Full auto covers only the workspace's own pull requests, and Gram couldn't confirm this one is the worker's own: ${explanation.reason}${detail === undefined ? "" : ` (${detail})`}. ${fix} Then call ${tool} again so Gram verifies ownership. The call was refused; the user wasn't asked.`;
};

const heldWorktrees = (thread: Thread) =>
  [thread.checkout, ...(thread.extraCheckouts ?? [])].filter(
    (checkout) => checkout.kind === "worktree",
  );

const sameCheckout = (a: Pick<Checkout, "path" | "hostId">, b: Pick<Checkout, "path" | "hostId">) =>
  hostOf(a) === hostOf(b) && samePath(a.path, b.path);

/**
 * Remember a branch only when observed in a worktree this worker holds on this machine, never one
 * it follows, and never one another machine reports, for the claims a merge fence records
 * (`thread-store.ts`). Recorded with its machine, so another machine's folder at the same path
 * never inherits it.
 */
export const withOwnedBranch = (
  thread: Thread,
  observed: Pick<Checkout, "path" | "hostId">,
  branch: string | undefined,
): Thread => {
  if (
    thread.spawnedBy === undefined ||
    branch === undefined ||
    !isLocalHost(observed) ||
    !heldWorktrees(thread).some((checkout) => sameCheckout(checkout, observed)) ||
    thread.ownedBranches?.some(
      (owned) =>
        owned.hostId === LOCAL_HOST_ID &&
        samePath(owned.path, observed.path) &&
        owned.branch === branch,
    )
  )
    return thread;
  return {
    ...thread,
    ownedBranches: [
      ...(thread.ownedBranches ?? []),
      { path: observed.path, branch, hostId: LOCAL_HOST_ID },
    ],
  };
};

const GITHUB_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "www.github.com",
  "ssh.github.com",
]);
const PLAIN_NAME = /^[A-Za-z0-9._-]+$/;
const PLAIN_HOST = /^[A-Za-z0-9.-]+$/;
const GIT_SUFFIX = /\.git$/i;

/** The repository a remote URL names, as `remoteRepoOf` reads it. */
export interface RemoteRepo {
  /** `ssh` for an scp-style URL too. */
  readonly transport: "https" | "ssh";
  /** Lowercased. */
  readonly host: string;
  /** The port it names; the transport's default (`443`, `22`) when it names none. */
  readonly port: string;
  readonly owner: string;
  /** Without its `.git` suffix. */
  readonly name: string;
}

/**
 * The one reading of a remote (a local `origin`, or the URL of a clone identity Gram recorded)
 * as a repository: whether it is the PR's repository (`remoteNamesRepo`) and how far a repo
 * reaches (`repo-reach.ts`) both go by it.
 *
 * Strict: an https URL (credentials allowed), an ssh URL or an scp-style address, with a plain
 * host and port, and a path of exactly an owner and a repository, each a plain GitHub name
 * (`[A-Za-z0-9._-]`, the owner without a dot at either end; one `.git` suffix in any case
 * dropped). ASCII only, with no `%`, query, fragment, backslash or further segment. `undefined`
 * for anything else, which names no repository: it is never the PR's, nor plainly another.
 */
export const remoteRepoOf = (url: string): RemoteRepo | undefined => {
  if (!/^[\x21-\x7e]+$/.test(url) || /[%?#\\]/.test(url)) return undefined;
  const https = /^https:\/\/(?:[^/@]+@)?([^/@:]+)(?::(\d+))?\/([^/]+)\/([^/]+?)\/?$/.exec(url);
  const ssh =
    https === null
      ? /^ssh:\/\/(?:[A-Za-z0-9._-]+@)?([^/@:]+)(?::(\d+))?\/([^/]+)\/([^/]+?)\/?$/.exec(url)
      : null;
  const scp =
    https === null && ssh === null
      ? /^(?:[A-Za-z0-9._-]+@)?([^/@:]+):()([^/]+)\/([^/]+?)\/?$/.exec(url)
      : null;
  const parts = https ?? ssh ?? scp;
  if (parts === null) return undefined;
  const [, rawHost = "", rawPort = "", owner = "", rawName = ""] = parts;
  const transport = https === null ? "ssh" : "https";
  if (!PLAIN_HOST.test(rawHost) || rawHost.startsWith(".") || rawHost.endsWith("."))
    return undefined;
  const name = rawName.replace(GIT_SUFFIX, "");
  if (
    !PLAIN_NAME.test(owner) ||
    owner.startsWith(".") ||
    owner.endsWith(".") ||
    !PLAIN_NAME.test(name) ||
    name === "." ||
    name === ".." ||
    GIT_SUFFIX.test(name)
  )
    return undefined;
  return {
    transport,
    host: rawHost.toLowerCase(),
    port: rawPort === "" ? (transport === "https" ? "443" : "22") : rawPort,
    owner,
    name,
  };
};

/**
 * The host a pull request's URL (as `gh` gives it) is on, lowercased: `github.com`, or the
 * Enterprise host `gh` is configured for. `undefined` for a URL it can't plainly read.
 */
export const prHostOf = (url: string): string | undefined => {
  const host = /^https:\/\/([A-Za-z0-9.-]+)(?::\d+)?\//.exec(url)?.[1];
  return host === undefined || host.startsWith(".") || host.endsWith(".")
    ? undefined
    : host.toLowerCase();
};

const onPrHost = (remoteHost: string, prHost: string): boolean =>
  GITHUB_HOSTS.has(prHost) ? GITHUB_HOSTS.has(remoteHost) : remoteHost === prHost;

/**
 * Whether the remote `url` is `repo` on the host of its PR (`prHost`, `prHostOf`'s): what
 * ownership asks of a worker's folder. The owner, the repository and the host must all match.
 */
export const remoteNamesRepo = (url: string | undefined, repo: string, prHost: string): boolean => {
  const named = url === undefined ? undefined : remoteRepoOf(url);
  return (
    named !== undefined &&
    sameRepo(`${named.owner}/${named.name}`, repo) &&
    onPrHost(named.host, prHost)
  );
};

const mayNameRepo = (url: string | undefined, repo: string): boolean => {
  const named = url === undefined ? undefined : remoteRepoOf(url);
  return named !== undefined && sameRepo(`${named.owner}/${named.name}`, repo);
};

const boundByAnotherThreadOrUnreadable = (thread: Thread, repo: string, number: number) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    const { threads, unknown } = yield* store.listThreadsForClaims;
    if (unknown.some((id) => id !== thread.id)) return true;
    return threads.some(
      (other) => other.id !== thread.id && !other.parked && claimsPr(other, { repo, number }),
    );
  });

type OpenedBy = "own-or-bot" | "own" | "anyone";

class NotOwned {
  readonly blocker: string;
  readonly detail: string | undefined;
  constructor(blocker: string, detail?: string) {
    this.blocker = blocker;
    this.detail = detail;
  }
}

interface CheckProgress {
  readingNow: string;
}

const notOwned = (blocker: string) => new NotOwned(blocker);

const unreadable = (blocker: string) => (error: { readonly message: string }) =>
  new NotOwned(blocker, redactedOneLine(error.message) ?? "it gave no reason");

const logUnread = (thread: Thread, repo: string, number: number, found: NotOwned, step: string) =>
  Effect.logWarning("a pull request's ownership could not be checked").pipe(
    Effect.annotateLogs({
      threadId: thread.id,
      pr: `${repo}#${number}`,
      step,
      blocker: found.blocker,
      error: found.detail ?? "",
    }),
  );

const headCheckedOutHere = (
  thread: Thread,
  head: string | undefined,
): Effect.Effect<boolean, never, Proc> =>
  head === undefined
    ? Effect.succeed(false)
    : Effect.forEach(
        heldWorktrees(thread).filter((checkout) => isLocalHost(checkout)),
        (checkout) =>
          git(checkout.path, ["rev-parse", "--verify", "--quiet", "HEAD"], {
            timeoutMs: 2_000,
          }).pipe(
            Effect.map((out) => out.status === 0 && out.stdout.trim() === head),
            Effect.orElseSucceed(() => false),
          ),
      ).pipe(Effect.map((here) => here.some(Boolean)));

const checkWorkerPr = (
  thread: Thread,
  repo: string,
  number: number,
  reviewedHead: string | undefined,
  authors: OpenedBy,
  progress: CheckProgress = { readingNow: "" },
) =>
  Effect.gen(function* () {
    const store = yield* ThreadStore;
    if (thread.workspaceId === undefined) return notOwned(OWNERSHIP_BLOCKERS.noWorkspace);
    progress.readingNow = "the workspace's projects";
    const { workspace } = yield* store
      .getWorkspace(thread.workspaceId)
      .pipe(Effect.mapError(unreadable(OWNERSHIP_BLOCKERS.projectsUnread)));
    const project = (yield* store.listProjects).find(
      (candidate) =>
        workspace.projectIds.includes(candidate.id) &&
        candidate.originIdentity !== undefined &&
        mayNameRepo(cloneUrlOf(candidate.originIdentity), repo),
    );
    if (project?.originIdentity === undefined)
      return notOwned(OWNERSHIP_BLOCKERS.repoNotInWorkspace);
    const folder = project.repoRoot ?? project.root;
    const cwd = (yield* folderExists(folder)) ? folder : tmpdir();
    progress.readingNow = "the pull request";
    const head = yield* prHead(cwd, number, repo).pipe(
      Effect.mapError(unreadable(OWNERSHIP_BLOCKERS.prUnread)),
    );
    if (!sameRepo(head.repo, repo)) return notOwned(OWNERSHIP_BLOCKERS.otherRepo);
    if (head.state !== "OPEN")
      return notOwned(
        head.state === undefined
          ? OWNERSHIP_BLOCKERS.stateUnknown
          : `it is ${head.state.toLowerCase()}`,
      );
    if (head.fork) return notOwned(OWNERSHIP_BLOCKERS.fork);
    if (authors !== "anyone") {
      progress.readingNow = "who opened the pull request";
      const provenance = yield* readPrProvenance(cwd, repo, number).pipe(
        Effect.mapError(unreadable(OWNERSHIP_BLOCKERS.authorUnknown)),
      );
      if (!provenance.sameRepo) return notOwned(OWNERSHIP_BLOCKERS.fork);
      const { login, kind } = provenance.author;
      if (kind === "other") return notOwned(OWNERSHIP_BLOCKERS.authorUnknown);
      const ownLogin = kind === "User" && login.toLowerCase() === provenance.viewer.toLowerCase();
      if (!ownLogin && !(authors === "own-or-bot" && kind === "Bot"))
        return notOwned(openedBy(login));
    }
    if (reviewedHead !== undefined && head.headRefOid !== reviewedHead)
      return notOwned(
        head.headRefOid === undefined
          ? OWNERSHIP_BLOCKERS.headUnknown
          : OWNERSHIP_BLOCKERS.headMoved,
      );
    const prHost = prHostOf(head.url);
    if (prHost === undefined) return notOwned(OWNERSHIP_BLOCKERS.hostUnknown);
    if (!remoteNamesRepo(cloneUrlOf(project.originIdentity), repo, prHost))
      return notOwned(OWNERSHIP_BLOCKERS.otherRepo);
    progress.readingNow = "which threads hold the pull request";
    if (yield* boundByAnotherThreadOrUnreadable(thread, repo, number))
      return notOwned(OWNERSHIP_BLOCKERS.otherThread);
    if (authors === "own" && !(yield* headCheckedOutHere(thread, head.headRefOid)))
      return notOwned(OWNERSHIP_BLOCKERS.headNotHere);
    return { path: cwd, branch: head.headRefName };
  }).pipe(
    Effect.catchCause((cause) => {
      const failure = Cause.squash(cause);
      const found =
        failure instanceof NotOwned
          ? failure
          : unreadable(OWNERSHIP_BLOCKERS.unverified)(
              failure instanceof Error ? failure : { message: String(failure) },
            );
      return logUnread(thread, repo, number, found, progress.readingNow).pipe(Effect.as(found));
    }),
  );

/** The workspace's own PR (`checkWorkerPr`, `own-or-bot`): what full auto merges. */
export const workerPrOwnership = (
  thread: Thread,
  repo: string,
  number: number,
  reviewedHead?: string,
) =>
  checkWorkerPr(thread, repo, number, reviewedHead, "own-or-bot").pipe(
    Effect.map((found) => (found instanceof NotOwned ? found.blocker : found)),
  );

/** Open, non-fork PR in a workspace project's repo, whoever opened it; confers no ownership. */
export const workerPrIdentity = (
  thread: Thread,
  repo: string,
  number: number,
  reviewedHead?: string,
) =>
  checkWorkerPr(thread, repo, number, reviewedHead, "anyone").pipe(
    Effect.map((result) => !(result instanceof NotOwned)),
  );

/**
 * Whether the PR `workerPrOwnership` found the workspace's own no longer stands as such, for a
 * recheck after a provider read: its host is unknown (`prHost`), or another thread now binds it.
 * The store only, no GitHub read. A doubt is a yes.
 */
export const ownedPrNoLongerStands = (
  thread: Thread,
  repo: string,
  number: number,
  prHost: string | undefined,
) =>
  (prHost === undefined
    ? Effect.succeed(true)
    : boundByAnotherThreadOrUnreadable(thread, repo, number)
  ).pipe(Effect.catchCause(() => Effect.succeed(true)));

/**
 * Why Gram won't run its own check of this PR's head on this machine, outside the agent's sandbox:
 * anything but the workspace's own account's PR with that exact head checked out in a worktree
 * the worker holds here. Every other head, a bot's included, gets CI alone.
 */
export const workerPrBlocker = (
  thread: Thread,
  repo: string,
  number: number,
  reviewedHead?: string,
) =>
  checkWorkerPr(thread, repo, number, reviewedHead, "own").pipe(
    Effect.map((found) => (found instanceof NotOwned ? found.blocker : undefined)),
  );

/** Whether full auto covers this PR as the workspace's own (`workerPrOwnership`). */
export const workerOwnsPr = (thread: Thread, repo: string, number: number) =>
  workerPrOwnership(thread, repo, number).pipe(Effect.map((found) => typeof found === "object"));

/** The refusal for a merge call on a PR that is merged or closed: there is nothing to merge. */
export const endedPrText = (repo: string, number: number, state: "merged" | "closed") =>
  `${repo}#${number} is ${state}, so there is nothing to merge; check it with pr_status. Nobody was asked.`;

const refusalFor = (
  found: NotOwned,
  { audience, tool }: { readonly audience: "worker" | "orchestrator"; readonly tool: string },
) => ownershipRefusalText(found.blocker, audience, tool, found.detail);

/**
 * At `full` autonomy, every ownership doubt returns a refusal to the calling agent instead of a
 * user card, never widening what is owned: `endedPrText` for a merged or closed PR, otherwise
 * what made it not the workspace's own and what to do. `undefined` only when ownership is
 * verified. The caller has already established the full-autonomy delegation.
 */
export const ownershipRefusal = (
  thread: Thread,
  repo: string,
  number: number,
  options: {
    readonly audience: "worker" | "orchestrator";
    /** The tool to call again. */
    readonly tool: string;
    /** Judge it as Gram's own local check does (`workerPrBlocker`), not as a merge. */
    readonly localCheck?: boolean;
  },
) =>
  Effect.suspend(() => {
    const progress: CheckProgress = { readingNow: "" };
    return Effect.gen(function* () {
      const found = yield* checkWorkerPr(
        thread,
        repo,
        number,
        undefined,
        options.localCheck === true ? "own" : "own-or-bot",
        progress,
      );
      if (!(found instanceof NotOwned)) return undefined;
      if (found.blocker === "it is merged") return endedPrText(repo, number, "merged");
      if (found.blocker === "it is closed") return endedPrText(repo, number, "closed");
      return refusalFor(found, options);
    }).pipe(
      Effect.timeoutOrElse({
        duration: "4 seconds",
        orElse: () => {
          const found = new NotOwned(
            OWNERSHIP_BLOCKERS.timedOut,
            `4 seconds ran out reading ${progress.readingNow}`,
          );
          return logUnread(thread, repo, number, found, progress.readingNow).pipe(
            Effect.as(refusalFor(found, options)),
          );
        },
      }),
      Effect.catchCause(() =>
        Effect.succeed(refusalFor(notOwned(OWNERSHIP_BLOCKERS.unverified), options)),
      ),
    );
  });
