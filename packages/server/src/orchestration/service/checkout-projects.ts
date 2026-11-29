import {
  checkoutRepoName,
  checkoutRepoOf,
  isLocalHost,
  type Checkout,
  type Project,
} from "@gram/contracts";
import { samePath } from "@gram/git";
import { repositoryOfIdentity } from "../../host/repos.ts";
import type { ExtraCheckoutFacts } from "../git-facts.ts";
import type { ExtraRepoFacts } from "../ledger.ts";
import type { PromptWorktree } from "../prompt.ts";

/**
 * The project a checkout belongs to: the one whose root is its repo's main checkout. A checkout on
 * another machine sits in a clone made there, which no project's root is: it belongs to the project
 * whose recorded origin names the repository its own recorded origin does
 * (`Checkout.cloneIdentity`, `Project.originIdentity`), so one repository is one project wherever
 * its worktree is.
 */
export const projectOfCheckout = (
  projects: Iterable<Project>,
  checkout: Checkout,
): Project | undefined => {
  const root = checkout.repoRoot ?? checkout.path;
  const known = [...projects];
  for (const project of known) if (samePath(project.root, root)) return project;
  if (isLocalHost(checkout) || checkout.cloneIdentity === undefined) return undefined;
  const repository = repositoryOfIdentity(checkout.cloneIdentity);
  if (repository === undefined) return undefined;
  return known.find(
    (project) =>
      project.originIdentity !== undefined &&
      repositoryOfIdentity(project.originIdentity) === repository,
  );
};

/**
 * What the ledger knows of a worker's worktree in another repository: its project
 * (`projectOfCheckout`), what its last sample found, and its repository, as sampled here or, for a
 * checkout on another machine, which isn't sampled, as Gram recorded its origin.
 */
export const extraRepoFactsOf = (
  projects: Iterable<Project>,
  checkout: Checkout,
  sampled: ExtraCheckoutFacts | undefined,
): ExtraRepoFacts => ({
  checkout,
  project: projectOfCheckout(projects, checkout),
  files: sampled?.files ?? [],
  signatures: sampled?.signatures,
  repo: sampled?.repo ?? checkoutRepoOf(checkout),
});

/** A worker's other worktrees as its prompt and the tools' results name them. */
export const worktreesOf = (
  projects: Iterable<Project>,
  extras: ReadonlyArray<Checkout>,
): ReadonlyArray<PromptWorktree> => {
  const known = [...projects];
  return extras.map((extra) => ({
    project: projectOfCheckout(known, extra)?.name ?? checkoutRepoName(extra),
    path: extra.path,
    ...(extra.branch === undefined ? {} : { branch: extra.branch }),
  }));
};
