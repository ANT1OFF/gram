import type { AssignedIssues, StartFromIssue, StartFromSearch } from "@gram/contracts";

/** `startFrom.*` and `issues.assigned`: issues and PRs read through the user's own `gh` login. */
export interface StartFromApi {
  /**
   * Issues and PRs that match New's Start from: the one `repo`/`number` names (the project's own
   * repository without `repo`), else a text search of `query` in the project's repository.
   */
  startFromSearch(request: {
    projectRoot: string;
    query: string;
    repo?: string;
    number?: number;
  }): Promise<StartFromSearch>;
  /** One issue's title and body: outside content, never the user's words. */
  startFromIssue(projectRoot: string, repo: string, number: number): Promise<StartFromIssue>;
  /** Open issues assigned to the signed-in `gh` user; none, with why, without `gh`. */
  assignedIssues(): Promise<AssignedIssues>;
}
