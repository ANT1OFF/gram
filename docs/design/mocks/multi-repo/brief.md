# Threads across several repos: brief

**Problem.** A thread can work in several repos at once: it opens in one repo's worktree and has a
worktree in each of the others. Every repo is meant to be equal, but three places still show only
the first repo, or don't say which repo something belongs to:

- The sidebar row's PR chips are one per PR, but they read `#1109` and `#412` with no repo, so
  you have to hover to tell which repo a PR is in.
- The Diff panel and the turn card under a turn ("5 files changed") cover the first repo only.
  The worker banner says so: "Rewind, the diff panel and the review monitor follow web only."
- The Files panel's tree lists only the first repo. A file in another repo opens in a preview
  when the agent links to it, but you can't browse that repo.

**Who and where.** Anyone following a worker, or a profile thread, that spans repos: from the
sidebar, the thread's turn cards, and the right panel's Diff and Files tabs, on desktop and on a
phone.

**Must show.**

- A synthetic workspace, Acme, and a thread "Shared session sign-in" in three repos: `web` (where
  the session opens), `api` and `infra`. All three are on branch `feat/shared-session`.
- PRs: web #1109 with checks passing, api #412 with a failing check, and none in infra.
- One turn at 14:32 changed 5 files: web 3 (+48 −12) and api 2 (+31 −4). It didn't touch infra.
- Diff: per repo, with each repo's branch and base. Files: every repo's tree.
- The turn card's Undo, and its limit today: Undo and rewind put back web only until checkpoints
  span repos. The layout must leave room for an action per repo later.

**Out of scope.** Checkpoints, rewind and undo across repos (a later step), the PR panel, the
Terminal, and choosing the repos.

**Open questions (defaults taken).**

- Repo names come from the project names, which are short. Long names are cut at the end.
- The session's own repo is listed first, and nothing else marks it out.
- A repo with no changes in the chosen scope gets a single quiet line in the diff rather than
  being hidden, so a missing repo never reads as "not tracked".
