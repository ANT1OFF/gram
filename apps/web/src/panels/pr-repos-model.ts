import {
  checkoutRepoName,
  checkoutRepoOf,
  effectiveCheckout,
  sameRepoName,
  samePr,
  type BoundPr,
  type GitState,
  type Thread,
  type WorkerPr,
} from "@gram/contracts";

import { mergeWaitsOn, type PrFacts, type PrRefSource } from "@/components/pr-marks-model";
import { repoOfPrUrl } from "./pr-identity";
import { extraRowsOf, prRowOf } from "@/thread/pr-strip-model";

/** The thread's fields its PR tab reads to tell one repository from several. */
export type ReposThread = Pick<
  Thread,
  "checkout" | "currentCheckout" | "extraCheckouts" | "boundPr" | "extraPrs" | "babysit"
>;

/** One PR of a repository's section, from its binding and its badge. */
export interface RepoPr {
  /** `owner/repo`, when known. */
  readonly fullRepo: string | undefined;
  readonly number: number;
  /** The thread's own PR, which the PR tab can open in full. */
  readonly own: boolean;
  /** Its binding, when it is bound or followed. */
  readonly bound: BoundPr | undefined;
  readonly url: string | undefined;
  readonly title: string | undefined;
  readonly baseRef: string | undefined;
  readonly headRef: string | undefined;
  readonly additions: number | undefined;
  readonly deletions: number | undefined;
  /** The badge as facts; absent until its first lookup lands. */
  readonly facts: PrFacts | undefined;
  /** The checks that gate its merge and fail, by name, when a read named them. */
  readonly failingChecks: readonly string[];
  /** What GitHub's merge of it waits on beyond what the facts say (`mergeWaiting`). */
  readonly mergeWaiting: string | undefined;
}

/** A repository the thread works in or has a PR in, with its PR when it has one. */
export interface RepoSection {
  readonly key: string;
  /** Its short name, as the thread's other surfaces name it. */
  readonly name: string;
  /** The branch the thread's worktree there is on, when it has one. */
  readonly branch: string | undefined;
  readonly pr: RepoPr | undefined;
}

/** The repositories' names, the thread's own first, then one per extra checkout in their order. */
export interface RepoNames {
  readonly primary: string;
  readonly others: readonly string[];
}

const shortRepo = (repo: string) => repo.split("/").at(-1) ?? repo;

const SETTLED = new Set(["merged", "closed"]);

/** How many PRs the thread has: its own (bound, else its branch's) and those it follows. */
export const prCountOf = (thread: ReposThread, git: GitState | undefined): number =>
  (prRowOf(thread.boundPr, git) === undefined ? 0 : 1) + (thread.extraPrs?.length ?? 0);

/**
 * Whether the PR tab lists a section per repository: the thread works in more than one, or has more
 * than one PR. One PR in one repository keeps the PR tab as it is.
 */
export const showsRepoSections = (thread: ReposThread, git: GitState | undefined): boolean =>
  (thread.extraCheckouts?.length ?? 0) > 0 || prCountOf(thread, git) > 1;

/**
 * One section per repository, in the order the thread names them: its own repository first, then
 * the others that have a PR, then a PR in a repository it has no worktree in, and last the
 * repositories with none, each a quiet row. A PR belongs to the checkout of its repository, by the
 * origin Gram recorded for the checkout (`checkoutRepoOf`), which a clone on another machine has
 * though its git state names no origin; else by the thread's own origin, else by the repository's
 * short name. A second PR in one repository gets a section of its own, and two checkouts of one
 * repository take its PRs in turn, told apart by their branches.
 */
export function repoSectionsOf(
  thread: ReposThread,
  git: GitState | undefined,
  names: RepoNames,
): readonly RepoSection[] {
  const own = effectiveCheckout(thread);
  const extras = thread.extraCheckouts ?? [];
  const named = names.others.length === extras.length;
  const places = [
    {
      key: own.path,
      name: names.primary,
      repo: checkoutRepoOf(own) ?? git?.origin,
      branch: git?.branch ?? own.branch,
      local: true,
    },
    ...extras.map((extra, index) => ({
      key: extra.path,
      name: named ? names.others[index]! : checkoutRepoName(extra),
      repo: checkoutRepoOf(extra),
      branch: extra.branch,
      local: false,
    })),
  ];
  const prs: { readonly pr: RepoPr; readonly local: boolean }[] = [];
  const row = prRowOf(thread.boundPr, git);
  if (row !== undefined) {
    prs.push({
      local: row.localRepo || row.fullRepo === undefined,
      pr: {
        fullRepo: row.fullRepo,
        number: row.number,
        own: true,
        bound: thread.boundPr,
        url: row.url,
        title: row.title,
        baseRef: badgeOf(git, row.fullRepo, row.number)?.baseRef,
        headRef: row.branch,
        additions: row.additions,
        deletions: row.deletions,
        facts: row.facts,
        failingChecks: badgeOf(git, row.fullRepo, row.number)?.failingChecks?.names ?? [],
        mergeWaiting: thread.boundPr?.mergeWaiting?.why,
      },
    });
  }
  for (const extra of extraRowsOf(thread.extraPrs, git)) {
    const bound = thread.extraPrs?.find((each) =>
      samePr(each, { repo: extra.fullRepo, number: extra.number }),
    );
    const badge = badgeOf(git, extra.fullRepo, extra.number);
    prs.push({
      local: extra.localRepo,
      pr: {
        fullRepo: extra.fullRepo,
        number: extra.number,
        own: false,
        bound,
        url: extra.url,
        title: extra.title,
        baseRef: badge?.baseRef,
        headRef: extra.branch,
        additions: extra.additions,
        deletions: extra.deletions,
        facts: extra.facts,
        failingChecks: badge?.failingChecks?.names ?? [],
        mergeWaiting: bound?.mergeWaiting?.why,
      },
    });
  }
  const taken = new Map<string, RepoPr>();
  const loose: RepoSection[] = [];
  for (const { pr, local } of prs) {
    const short = pr.fullRepo === undefined ? undefined : shortRepo(pr.fullRepo).toLowerCase();
    const place =
      places.find((each) => !taken.has(each.key) && sameRepoName(each.repo, pr.fullRepo)) ??
      (local
        ? places[0]
        : places.find(
            (each) => !each.local && each.repo === undefined && each.name.toLowerCase() === short,
          ));
    if (place !== undefined && !taken.has(place.key)) {
      taken.set(place.key, pr);
      continue;
    }
    loose.push({
      key: `${pr.fullRepo ?? ""}#${pr.number}`,
      name: place?.name ?? (pr.fullRepo === undefined ? `#${pr.number}` : shortRepo(pr.fullRepo)),
      branch: pr.headRef,
      pr,
    });
  }
  const placed = places.map((place): RepoSection => ({
    key: place.key,
    name: place.name,
    branch: place.branch,
    pr: taken.get(place.key),
  }));
  return [
    ...placed.filter((section) => section.pr !== undefined),
    ...loose,
    ...placed.filter((section) => section.pr === undefined),
  ];
}

const badgeOf = (git: GitState | undefined, repo: string | undefined, number: number) =>
  [git?.pr, ...(git?.extraPrs ?? [])].find(
    (badge) =>
      badge !== undefined &&
      badge.number === number &&
      (repo === undefined || repoOfPrUrl(badge.url)?.toLowerCase() === repo.toLowerCase()),
  );

const listed = (names: readonly string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** The PRs a bound PR's merge waits on: its `merge_when_ready` `after`, then its `depends_on`. */
export const waitsOfBinding = (bound: BoundPr): readonly PrRefSource[] =>
  mergeWaitsOn({
    intent: bound.mergeWhenReady === undefined ? undefined : { after: bound.mergeWhenReady.after },
    dependsOn: bound.dependsOn?.map((dependency) => ({
      repo: dependency.repo,
      number: dependency.number,
      state: dependency.seen?.state,
      mergeAfter: dependency.mergeAfter,
    })),
  });

/**
 * The order the thread's PRs merge in, a line each for a PR that waits on another: "web #1109 waits
 * for api #412". A PR is named by its section's repository, one outside the thread by its
 * repository's short name. Empty when nothing waits, so the strip isn't drawn.
 */
export function mergeOrderLines(sections: readonly RepoSection[]): readonly string[] {
  const nameOf = (ref: PrRefSource) =>
    sections.find(
      (section) =>
        section.pr?.fullRepo !== undefined &&
        samePr({ repo: section.pr.fullRepo, number: section.pr.number }, ref),
    )?.name ?? shortRepo(ref.repo);
  return sections.flatMap((section) => {
    const pr = section.pr;
    if (pr?.bound === undefined) return [];
    const state = pr.facts?.state?.toLowerCase();
    if (state !== undefined && SETTLED.has(state)) return [];
    const waits = waitsOfBinding(pr.bound);
    if (waits.length === 0) return [];
    const after = waits.map((ref) => `${nameOf(ref)} #${ref.number}`);
    return [`${section.name} #${pr.number} waits for ${listed(after)}`];
  });
}

/** A PR's own local check, from its worker's ledger row, in a few words. */
export function localCheckText(
  pr: Pick<WorkerPr, "localCheck"> | undefined,
): { readonly kind: "running" | "passed" | "failed"; readonly text: string } | undefined {
  const check = pr?.localCheck;
  if (check === undefined) return undefined;
  switch (check.status) {
    case "running":
      return { kind: "running", text: "Running" };
    case "passed":
      return { kind: "passed", text: "Passed" };
    case "failed":
      return {
        kind: "failed",
        text: check.reason === undefined ? "Failed" : `Failed: ${check.reason}`,
      };
  }
}
