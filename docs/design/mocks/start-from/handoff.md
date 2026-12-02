# Start from an issue, a PR or a branch: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v1.html)

## Target

`v1.html`, direction **A Field** (board `#a-field`), and the **Palette issues** board. The build
must match A's four states:

- **empty**: "Start from" above "What needs doing", in both New forms (Team and Chat), with its
  placeholder naming what it takes.
- **results**: a listbox under the field, one 36 px row per match: the kind's glyph, `#n` in mono,
  the title cut at its end, and the kind and state at the edge. The arrow keys move the
  `row-cursor`, Enter picks, Esc closes. Branches match from the repository's branch list as you
  type; issues and PRs come from `gh` 200 ms after typing stops.
- **picked**: the field becomes a chip (glyph, `#n`, title, a clear button). An issue's title and
  body show inside the draft's slab as a quoted block the person can read but not edit, and go to
  the agent fenced and marked as the issue's text, never as their words. Chat's new worktree is
  named `<number>-<title-slug>` under the usual prefix, from the default branch, with "named from
  #n" beside it.
- **signed out**: one muted line under the field with `gh auth login`; branches still match.

Palette: "Issues assigned to you" rows; Enter on one opens New with it in Start from, or opens
the thread that already started from it.

## Decisions

- A Field was picked; B In the draft and C Where are dropped.
- A PR in Chat checks out its head as Check out a PR does (a worktree on its branch, a thread that
  follows the PR), then sends the draft there. In Team the brief names the PR.
- A branch in Chat starts a new worktree on it (a remote-only branch from `origin/<name>`); in Team
  the brief names it.
- An issue's text is appended at send, below what the person typed; the textarea stays theirs.

## Parts

| Mock                 | Code                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| `.inp` Start from    | a plain input with the composer's field classes, `role="combobox"`     |
| `.pop` result rows   | a listbox styled as the mention menu (`composer/mention-menu.tsx`)     |
| `.chip` picked       | the Where chips' shape (`WhereFact`), with an `icon-xs` clear `button` |
| `.quote` in the slab | new: a read-only quote block over the textarea, `text-meta` mono       |
| `.note` signed out   | `text-meta text-muted-foreground` line                                 |
| Palette rows         | `palette/palette-body.tsx` items in their own group                    |

## Deviations allowed

Real titles and lengths, the exact words of the hint and placeholder, and the issue glyph
(Lucide `CircleDot`). Not the field's place, the four states or the quoted block being read-only.

## Gaps

`[Issue title]`, `[Issue body]`, `[Pull request title]`, `[owner/repo]`, `[repo]`: real data.
