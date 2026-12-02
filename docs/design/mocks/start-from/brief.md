# Start from an issue, a PR or a branch

Idea 2 of the UX study of 2 December 2026: one field in New that takes an issue, a pull request
or a branch, or its URL.

## Problem

Most tasks begin as a GitHub issue. Today a person copies its title and body into New task, then
retypes a branch name under Checkout. A PR is checked out from a separate ⌘K dialog ("Check out
a PR"), and an existing branch can't be picked as the start at all. Gram reads no issues.

## Who and where

Anyone starting work from New (`/new-task` for Team, `/new` for Chat) in a repository whose
`origin` is on GitHub, signed in to the `gh` CLI. And from ⌘K: the issues assigned to them.

## Must show

- The field empty, with what it takes: `#123`, `owner/repo#123`, an issue or PR URL, a branch.
- Results while typing: an issue, a PR and a branch can all match one query (`#42` is an issue or
  a PR; `fix-login` is a branch). Rows are one line: glyph, `#42`, title, trailing kind or state.
- Picked:
  - **Issue**: the draft gets the issue as quoted outside text (a fenced block headed with where
    it came from), never as the user's own words; Chat's checkout becomes a new worktree on
    `<prefix>/<number>-<title-slug>` from the default branch.
  - **PR**: Chat checks out the PR's head (today's Check out a PR); Team's brief names the PR.
  - **Branch**: Chat starts a new worktree on that existing branch.
- Not signed in to `gh` (or `gh` missing): one muted line saying so and the command that fixes
  it, not an error.
- A pasted URL of another repository than the one picked.
- ⌘K: "Issues assigned to you" rows with Start (and Open where a thread already started from it).

## Out of scope

- Other trackers (GitLab, Linear, Jira). GitHub through the user's own `gh` only.
- The palette's empty state and other palette polish (another task).
- Creating issues, commenting on them, closing them.

## Open questions (defaults picked)

- Where the field sits: the three directions on the page. Default A.
- Issue lists live only in ⌘K and as the field's suggestions when empty; no new view. Default yes.
- Branch name from an issue: `<prefix>/<number>-<slug>`, slug from the title, at most 40
  characters. Default yes.
- The issue's body is quoted into the draft, editable, so the person sees what the agent gets.
  Default yes.
