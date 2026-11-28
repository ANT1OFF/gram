# Threads across several repos: decisions

One line per review round: what was asked, what changed, in which version. The mock-review skill
keeps this; the build reads it with the approved version.

- 2026-11-28, v1 → v2: Johan asked for the PR and Files panels in full before he picks. v2 draws them for each direction: each repo's PR with checks, review, local check and merge (merge when ready, watching), infra with no PR, and Files with roots, an open file and filtered empty and loading states. Desktop boards gain pr, files and files-filter states (B adds pr-none); phone boards gain pr and file. v1's Diff states are kept as they were.
- 2026-11-28, v2: approved: A + merge-order strip (Johan, 2026-11-28). The build matches A Repo sections (pr, files, files-filter; desktop and phone) and takes C One tree's Merge order box above A's sections. A's Diff state is drawn but not built: per-repo turn diffs, checkpoints and Undo wait for the server.
- 2026-11-29, build: deviations from v2, each for a reason the contract or the server gives.
  - Section lines carry no buttons (Run again, Merge…, Rerun failed, Stop): those calls act on the thread's own PR only. The own PR's header opens today's full PR tab, where they are; another repo's header opens its PR on GitHub, since `git.prDetail` serves the thread's own PR only.
  - The merge order is C's box with a line per PR that waits ("web #1109 waits for api #412"), not a numbered list with each PR's state: the sections under it already say the state.
  - The Diff bar and the turn card name the first repo ("3 files changed in web", the Diff's hover names the repos left out) and the turn card keeps "Undo puts back web's files only, for now."; the per-repo Diff and the turn card's per-repo lines wait for the server. Uncommitted and Branch stay as today: `git.diff` serves the thread's checkout only.
  - The banner says "Undo and rewind put back web only, for now." as the mock words it; the review monitor is no longer named, since every bound PR gets it.
  - A repo with no PR says "No pull request · its branch", not "no commits ahead of main": the thread knows no ahead count for its other worktrees.
  - Filtering lists each repo's matching files by their path from `fs.files`; on another machine, where that call can't reach the worktree, a repo filters its open folders as the tree does today.
  - Section headers use the raised surface, and the Watching line names what wakes the thread ("Checks and review · wakes this thread") where Watch PR isn't on.
