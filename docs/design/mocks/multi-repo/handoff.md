# Threads across several repos: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v2.html)

## Target

`v2.html`, direction **A Repo sections**, with the **Merge order** box from **C One tree**'s pr
state above its sections. The build must match these boards and states:

- **A Repo sections** (1280 × 800):
  - the sidebar: a worker's PR chips name their repo (`web`, `api`) in place of the number once its
    PRs span more than one repo; the number moves to the chip's hover card;
  - `pr`: the tab reads "PRs 2"; a summary line ("2 pull requests in web and api · none in infra")
    with Refresh; one section per repo, the session's own first: header (chevron, repo, state pill,
    `#number`, +/−, open link), title, `base ← head`, then a line each for Checks, Review, Local
    check, Merge and Watching; a repo without a PR is one quiet row ("No pull request · …"). A
    section's header opens that PR in full, as the PR tab shows it today;
  - `files`: a root row per repo with its branch and its PR's chip, folded or open on its own,
    above the open file's tabs;
  - `files-filter`: each root empties ("No file names match “cookie” in web") and loads on its own
    row;
  - `diff`: drawn, not built now (see Gaps).
- **A Repo sections · phone** (390 × 844): `sidebar`, `pr`, `files` and `file`, with 44 px rows; the
  sections drop the title and change size, and keep the lines.
- **C One tree**, `pr` state: only the Merge order box, as a line per PR that waits on another
  ("web #1109 waits for api #412"), shown only when there is an order.

B Repo picker and C's table are dropped. One PR in one repo keeps today's PR tab, Files and chips.

## Decisions

All lines of [decisions.md](decisions.md) hold: v2 drew the PR and Files panels in full, and v2 was
approved as A plus C's merge-order strip.

## Parts

| In the mock                       | In the build                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `.m-chip` with a repo name        | `PrChipFace` in `orchestration/overview-pr-chips.tsx`, `repoLabels` in its model |
| `.m-card` (hover card)            | `PrGlyphCardEntry` in `components/pr-glyph.tsx`, unchanged: it names `repo#N`    |
| `.m-tabs` "PRs 2"                 | `TabFace` `tally` in `components/right-panel.tsx`                                |
| `.m-bar` summary, `.m-ib` refresh | New: `RepoSections` in `panels/pr-repos.tsx`; `RefreshButton`                    |
| `.m-prsec`, `.hd`, `.m-pill`      | New: `RepoSectionView` in `panels/pr-repos.tsx`; `PR_STATE_DISPLAY`              |
| `.m-rd` lines                     | New: `sectionLines` in `panels/pr-repos-lines.ts`; `PrMarkIcon`                  |
| `.m-prsec.quiet`                  | `RepoSectionView` without a PR                                                   |
| `.m-plan` Merge order             | New: `MergeOrder` in `panels/pr-repos.tsx`, `mergeOrderLines` in its model       |
| `.m-node.root`, `.m-branch`       | New: `RootRow` in `panels/files/file-tree.tsx`; `useFileRoots` for its chip      |
| `.m-node.quiet`, `.m-node.load`   | `TreeLevel`'s empty row and its Loading shimmer, per root                        |
| `.spinner`                        | `Spinner` (`motion`)                                                             |
| `.btn sm` (Merge…, Rerun…, Stop)  | `button`; in the full PR view only (see Deviations)                              |
| `.m-banner`                       | `WorkerBanner` in `orchestration/worker-banner.tsx`                              |
| `.m-turn`                         | `TurnFilesChip` in `thread/turn-files-chip.tsx`                                  |

Data: the sections come from `Thread.boundPr`, `extraPrs` and `extraCheckouts`, with each PR's
badge in `GitState.pr` and `extraPrs` (`repoSectionsOf`); a worker's local check comes from its
ledger row (`WorkerPr.localCheck`). A line is left out when its field is absent.

## Deviations allowed

- Real lengths: a long repo name or branch is cut at its end; the header keeps the name and number.
- A line is left out when the contract has nothing for it (no local check for a thread that isn't a
  worker, no Watching without a monitor).
- Not allowed: a different order of sections, a tinted pill or row for a failing PR, a merge order
  box with nothing in it, or any change to a thread with one PR in one repo.

## Gaps

- The `diff` states (per-repo Diff and the turn card's per-repo lines) wait on turn diffs and
  checkpoints across repos; until then the Diff bar and the turn card name the first repo and say
  that Undo puts back its files only.
- No bracketed placeholders are left in the page.
