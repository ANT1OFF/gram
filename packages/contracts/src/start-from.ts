import * as Schema from "effect/Schema";

/**
 * Whether issues and PRs can be read: through the user's own `gh` login, which Gram never stores.
 * `missing` when `gh` isn't installed, `signedOut` when it is but `gh auth status` fails.
 */
export const GhReach = Schema.Literals(["ready", "signedOut", "missing"]);
export type GhReach = typeof GhReach.Type;

/** An issue or a pull request a New task can start from. */
export const StartFromItem = Schema.Struct({
  kind: Schema.Literals(["issue", "pr"]),
  /** `owner/name`. */
  repo: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  /** `open`, `closed` or `merged`, lowercase. */
  state: Schema.String,
});
export type StartFromItem = typeof StartFromItem.Type;

/** `startFrom.search`: what matches the field's text, from GitHub; branches come from `git.branches`. */
export const StartFromSearch = Schema.Struct({
  gh: GhReach,
  items: Schema.Array(StartFromItem),
  /**
   * The project's own repository (`owner/name`), absent when its `origin` isn't on GitHub. Only it
   * is read: a ref to another repository finds nothing, and the field says whose it is.
   */
  origin: Schema.optionalKey(Schema.String),
});
export type StartFromSearch = typeof StartFromSearch.Type;

/** `startFrom.issue`: an issue's text, which is outside content wherever it goes. */
export const StartFromIssue = Schema.Struct({
  ...StartFromItem.fields,
  body: Schema.String,
});
export type StartFromIssue = typeof StartFromIssue.Type;

/** An open issue assigned to the signed-in `gh` user. */
export const AssignedIssue = Schema.Struct({
  repo: Schema.String,
  number: Schema.Int,
  title: Schema.String,
  url: Schema.String,
  /** ISO-8601. */
  updatedAt: Schema.String,
  /** A known project whose origin is `repo`, so New can start from it there. */
  projectRoot: Schema.optionalKey(Schema.String),
});
export type AssignedIssue = typeof AssignedIssue.Type;

export const AssignedIssues = Schema.Struct({
  gh: GhReach,
  issues: Schema.Array(AssignedIssue),
});
export type AssignedIssues = typeof AssignedIssues.Type;
