# Threads across several repos: decisions

One line per review round: what was asked, what changed, in which version. The mock-review skill
keeps this; the build reads it with the approved version.

- 2026-11-28, v1 → v2: Johan asked for the PR and Files panels in full before he picks. v2 draws them for each direction: each repo's PR with checks, review, local check and merge (merge when ready, watching), infra with no PR, and Files with roots, an open file and filtered empty and loading states. Desktop boards gain pr, files and files-filter states (B adds pr-none); phone boards gain pr and file. v1's Diff states are kept as they were.
- 2026-11-28, v2: approved: A + merge-order strip (Johan, 2026-11-28). The build matches A Repo sections (pr, files, files-filter; desktop and phone) and takes C One tree's Merge order box above A's sections. A's Diff state is drawn but not built: per-repo turn diffs, checkpoints and Undo wait for the server.
