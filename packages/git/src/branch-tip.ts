/**
 * `branch` as a part of a GitHub API path: its own slashes stay slashes, since a route in front of
 * GitHub may refuse encoded ones.
 */
export const branchInPath = (branch: string): string =>
  branch.split("/").map(encodeURIComponent).join("/");

/** The `gh api` path of `branch`'s tip in `repo`; its answer holds the commit at `object.sha`. */
export const branchTipPath = (repo: string, branch: string): string =>
  `repos/${repo}/git/ref/heads/${branchInPath(branch)}`;
