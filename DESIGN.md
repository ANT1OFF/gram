# Gram design notes

[Up: Gram README](README.md) · [Mock-first playbook](docs/orchestration/playbooks/mock-first.md)

What an agent needs to know to draw something that looks like Gram, before a mock or a UI change.
The theme stylesheet is the source of truth; this page explains it and the habits around it.

## Look

- **One look: Glass** ([looks.ts](packages/themes/src/looks.ts)). Palettes are the user's
  choice; design against the Neutral palettes (`neutral`, `neutral-dark`) and check the others
  don't break.
- **Type:** the look's sans for the interface and its mono for code, paths, hashes and numbers that
  line up; sizes and weights are the [type scale](#tokens).
- **Colour from tokens only:** one `accent` for the primary action and the current place, and
  status colours only where they mean that status.
- **Colour that says whose it is.** Beside the status colours, two marks carry a colour of their
  own, on the glyph alone, never a fill, a pill or a row: an agent's mark in its provider's brand
  colour (`AgentIcon`), the same in every theme, and the orchestrator's glyph in `orchestrator`
  (`ROLE_TONE`). A worker's glyph stays in the colour around it.
- **One meaning per status colour.**
  - Amber is "needs you" (an approval, a question, an ask) and nothing else: `status-needs` for its
    words, `status-needs-mark` for its dots, icons and borders. It outlines on a neutral fill,
    never a tinted one.
  - Working and running take `status-working` (the accent), failing `danger`, done `success` or
    muted, and merged `merged`.
  - Informational marks (a PR waiting on review, a paused workspace, a held brief) stay neutral
    or outlined. A file's type, a pending check, a stale stage and a caution that isn't one of
    `warning`'s cases below are neutral too: the glyph's shape says it, not a status colour.
  - **Progress is grey.** A stage or progress bar draws the steps behind in grey and the step it
    stands on in the accent (the current place), never in the worker's status colour: the status
    is the dot and words beside it.
  - **A pull request stays quiet:** its chip or link is muted words in a neutral or outlined box,
    and the colour is on its glyphs only (merged on the state glyph, red on a failing check's), so a
    failing or merged PR adds one coloured mark, not a tinted pill or a second red line.
  - **One dot per state, and few states**, the same in the sidebar and the Work list
    (`StatusDot`, whose hover says what each means, so the dots need no legend). Waiting on
    something outside it is a hollow accent ring, still in every motion setting (`PendingRing`
    as a glyph): only a turn under way turns.
  - **One alarm per failure:** the error's card in the transcript and the thread's one red dot.
    Everything else stays neutral: the plan strip, the title bar, a label's chip (named, never
    tinted).
  - `warning` is for a caution on a setting the user chose: Allow all (amber with its lock, on
    purpose), Allow for pushes and merges, a key clash, and the usage meter from 90% of a limit (red once
    spent with no credits); and for a caution that saving would overwrite work (a file changed
    under an open edit).
- **Radii are soft** (`radius-xs` to `radius-xl`); small marks (a key cap, a bar, a swatch) take
  `radius-2xs`.
- **A dialog fits the window** (`DialogShell`): a body that can grow scrolls, and its actions stay
  in view.
- **Rows:** lists, menus and the sidebar share one row shape, one line of one height (`ROW`,
  `ROW_TITLE` and `ROW_TRAIL` in `orchestration/overview-section.tsx`), so a list reads as even
  rows. A row's edge says only what its dot can't. Rows hold their order while the pointer or
  focus is in the list (`useHeldOrder`), so nothing slides from under a click.
  - **Every section's title has one look** (`SECTION_TITLE`). A Gram word's explanation ("Solo
    threads") is on its hover, never a dotted underline there. Marks centre on one column and
    titles start on one edge.
  - **A thread on another machine says which, and one on this machine says nothing**
    (`MachineMarker`). A machine nothing reaches takes the struck glyph, never a status colour:
    the glyph's shape says it.
  - The compact rail's tiles take a monogram in the tile's own text colour, never a coloured
    avatar, and their flyout heads with the whole name.
- **Spacing is on a 4 px step:** 4 or 8 px inside a row or card, 8 px between cards, 12 px
  around a list's rows and headings and between a reply's blocks, 16 px between sections and at a
  pane's edges. A settings row takes 8 px above and below, and a page's groups sit 24 px apart
  (`SETTINGS_STACK`) on every page. A table fills its pane: a column of fixed content (a
  date, a count) keeps its width and the columns of words share the rest, so a wide window leaves
  no dead gutter after the table. A table cell says a thing once.
- **Separate by surface and space before lines.** A group of rows is a raised card whose fill is
  the step off the page; in dark it takes no outline (`border-edge-group` is transparent there),
  and light keeps a hairline round its white card. Inside it a hairline between rows is
  the only line. Don't add a rule, a card edge or a glyph where space or the surface step already
  says it. A rail beside a list (a column of sections or folders that narrows it) is the one
  sunk region (`bg-rail`, `border-rail-edge`, `bg-rail-row-active`). An embedding app's theme may
  set `--rail-bg`, `--rail-edge` and `--rail-row-active`.
- **A settings row's** main control (a segment, a field, a switch) leads; a row of small
  secondary toggles beside it (Sidebar sections' checkboxes) is `text-body`, muted until checked.
  `settings-copy.test.tsx` holds every setting to a short name and one short line under it.
- **Titles and metadata:** a title at 14 to 15 px in `fg` (`text-body-strong` or `text-reading`),
  its metadata (where it is from, its state, a time, a chip's word) at 13 px in `fg-muted`
  (`text-meta`), never smaller. `text-caption` is only for what is never read for meaning: a key
  cap, a count badge, a footer's key legend. A third, quieter level (a hint, a step's evidence, a
  pending line) is `text-subtle` (`fg-subtle`), which holds the text floor like `fg-muted`. A
  disabled control's words are the one level under the floor, `text-disabled` (`fg-disabled`):
  subtle text on a button read as a live quiet one. Words in the accent's hue (a link, a current
  step's name) are `text-link` (`accent-text`); `text-primary` is a mark's colour, for glyphs. A title wraps
  to two lines before it is cut short at its end, and its hover says the whole of it; a sidebar
  row's title keeps to one line, so its rows stay even. Metadata a heading or the whole list already says is left out: no repo on each
  row when every row has the same one, no workspace under its own heading.
- **Key hints** inside a button are a key cap in the button's own text colour (`KEY_CAP`), never a
  faded one; elsewhere a hint goes in the tooltip.
- **The reading column** (`thread-column`) and Settings' `settings-column` are in
  [tokens.css](apps/web/src/styles/tokens.css): prose stops at `--reading-measure`, while code,
  tables and cards take the column's full width.
- **Icons: Lucide** at one optical stroke (`--icon-stroke`), never as decoration and never emoji.
  A glyph stands in for a word, never beside the word it repeats: a button that says "Edit" or
  "Restore defaults", a status line's counts and a picker that shows its words take no glyph, and
  a picker's glyph draws only once its words give way. A mark that says something its words don't
  (a row's state dot) stays. One size per
  context, from the tokens: `size-icon-bar` in a toolbar, `size-icon-row` beside UI text,
  `size-icon-chip` beside meta text and for a disclosure chevron wherever it sits, and
  `size-icon-empty` for an empty state's lead glyph ([theme.css](apps/web/src/styles/theme.css)).
  A glyph beside a line of text is centred on that line (`h-lh` on its box, or `mt-*` to its
  first line when the text wraps), never on the block.
  - An icon button is at least 28 px square (`icon-sm` for a toolbar, `icon-xs` in a row). Its
    tooltip names it and its shortcut at once, and its accessible name says the same; a `title` on
    an icon `Button` becomes that tooltip.
  - Chrome glyphs are `fg-muted` until hovered, focused or open, in the title bar's slot too (a
    thread's role glyph, Open beside); colour on a glyph is a status it means or whose it is (a
    provider's mark, the orchestrator's glyph), never decoration.
  - The open tab, view or toggle shows a background or an underline, never colour alone.
  - One meaning per glyph, and one glyph per meaning: the Inbox (everything that needs you) is
    `Inbox`, a needs-you mark or count `Hand`, review `Eye`, take over `HandGrab`, a setup problem
    `Wrench` (the banner's lead and its folded title-bar button, never a warning sign with a count
    beside the needs-you pill's), a question `MessageCircleQuestion`, an approval
    `ShieldQuestion`, a plan `ListChecks`, effort the gauge, usage and limits
    `ChartNoAxesCombined`, the orchestrator `Network`, a worker `Workflow`,
    Memory updates `MoonStar`, Focus `Moon`, Terminal `SquareTerminal`, History `History`, a wait
    `Hourglass`, another machine `Server` and one nothing reaches `ServerOff`. A row a chevron already folds needs no second glyph (an orchestrator's update is
    its chevron and time, and no rule: the transcript's 12 px block step sets it apart).
  - A control that acts on a choice names it: a sound's preview is one "Preview Chime" button
    beside the choice, never a row of bare play glyphs.
  - A button with words takes no glyph that says the same: no `Plus` beside "Add …" or "New …", no
    arrow or `ExternalLink` beside "Open …", no `Copy` beside "Copy …", no `RotateCw` beside
    "Retry", no `Play` beside "Run now" or "Continue", no `Undo2` beside "Undo". A menu item's
    leading glyph stays: it lines a list of items up and is scanned before the words.
  - A chart's legend is one compact line of short keys ("Break: no reading"), each key's hover
    and screen-reader text saying it in full, never a block of sentences above the charts.
- **Buttons have three styles** (`Button`, or `buttonVariants` on a link or a menu's trigger),
  never a hand-rolled bordered button:
  - **Filled primary** (`default`): the one action the view exists for, at most one per view
    ("Draft memory update" in Memory updates, "Allow once" on an approval). A destructive confirm takes the
    danger tone (`destructive`) in that place.
  - **Outline secondary** (`outline`): every other worded action that stands on its own: "Take
    over", "View changes", "Review", "Watch it run", "Always allow…". A list row's one lead action
    is outline, never filled, so a list of runs adds no primaries.
  - **Ghost tertiary** (`ghost`, or `link` for words inside a sentence): what steps back beside
    those ("Undo", "Cancel", "Discard"), icon buttons, and a toolbar's menus ("View").
  - `secondary` (the raised fill) is not an action style: it is only a toggle's on state and a
    control floating over content ("Jump to latest", a tile's corner icons).
- **A toolbar keeps two or three controls in sight;** the rest go behind one menu. The review's
  diff shows the file tree's toggle, one "View" menu (Unified or Split, Wrap lines, Hide
  whitespace changes, each checked in it) and Refresh.
- **A list row's trailing slot is its status, never an action:** History says what happened
  ("Merged", "Stopped", "Imported"), and what Enter does ("Open ⏎", "Resume ⏎") shows only on the
  cursor row, ahead of the status so the status column stays aligned.
- **One selection and focus style**, from the utilities under [Tokens](#tokens): `row-cursor` for
  the row the pointer or the arrow keys are on, `choice-selected` for a chosen value (with a check
  where it has room; never colour alone), and `focus-ring` for keyboard focus. A menu, list or
  dialog never rings as a whole.
- **The composer's toolbar is icons with their words on hover** (Johan's ruling, 2026-11-08: "we
  have moved too far in the text direction"). Every control on the row is a glyph whose words are
  its tooltip and its accessible name, and nothing measures or folds it. One exception: the
  model's name on the choices chip (Johan, 2026-11-11: "I want to actually see the model name").
  - The choices chip (model · effort · mode · speed) opens one popover with a section per
    dimension. A dimension that doesn't apply keeps its section, greyed, with why, so the rest
    never move.
  - While a turn is open (running, or waiting on an approval or a question) the send control is
    one delivery button before Stop, never a Steer and a Queue button side by side (ruling of
    2026-11-16). A way the turn can't take stays listed, greyed, its line saying why, so an option
    never silently goes.
- **One Work list:** everything a workspace has under way is the right panel's Work tab beside its
  orchestrator, in the order it needs someone: Needs you, To review, Ready to ship, Working,
  Shipped today. The sidebar lists workspaces and solo threads, never workers, and there is no
  second list on a page or in a dialog.
- **Review happens beside the chat.** An item opens in the same region, on its changes when they can
  be reviewed; Looks good goes on to the next one, and one Ship button merges what was approved.
- **Icon-only chrome names itself on hover** with the instant tooltip (`Hint`), never a native
  title. A hint opens when the pointer moves onto its trigger, never for one that appears under a
  resting pointer.
- **The title bar is icon-only and few.** A new control goes in the "…" unless it is needed at a
  glance.
- **A status strip keeps its words:** short of room it drops whole items from its end, never their
  words, so a count never stands alone and no two read the same.
- **One band above the transcript, one below, and only what nothing else says.**
- **The orchestrator's reply is the strongest thing in its chat.** Its updates and the events
  Gram's own tools report there are quiet meta lines, never cards, and a run of them folds into one
  line (`orchestration/stream-model.ts`); only an ask (amber) or a failure (red) colours one.
- **Motion is short and springy** (the look's `motion`), and none under reduced motion.
- **Pending actions** take `Button`'s `pending` and `pendingLabel` (`gram/button-pending` refuses
  a label swapped by hand). No spinner: only a turn under way turns.

## Tokens

Every size, space, radius, shadow and colour in `apps/web/src` comes from a token. The type scale
and radii are per look in [`@gram/themes`](packages/themes/src/looks.ts); spacing, elevation and
selection are in [theme.css](apps/web/src/styles/theme.css) and
[tokens.css](apps/web/src/styles/tokens.css).

**Type scale.** Seven steps, each with its line height; three carry a default weight that a
`font-*` class can still override.

| Class              | Size / line | Weight   | For                                                               |
| ------------------ | ----------- | -------- | ----------------------------------------------------------------- |
| `text-caption`     | 11 / 16 px  | inherits | Key caps, count badges, a key legend. Never meaning or a heading. |
| `text-meta`        | 13 / 20 px  | inherits | Metadata, timestamps, chips, help, a row's trailing words.        |
| `text-body`        | 14 / 20 px  | inherits | UI text: rows, menus, buttons, labels, settings.                  |
| `text-body-strong` | 14 / 20 px  | 500      | A row's or card's title; an emphasised label.                     |
| `text-reading`     | 15 / 24 px  | inherits | Content: messages, descriptions, inputs, a dialog's body.         |
| `text-title`       | 17 / 24 px  | 600      | Dialog, pane and section titles.                                  |
| `text-heading`     | 24 / 32 px  | 600      | A page's heading (a Settings page, an empty state, Welcome).      |

Headings separate from body by size, weight and tracking together; the look sets each step's
tracking.

**Spacing.** Tailwind's numeric steps are 4 px (`p-1` is 4 px, `p-4` 16 px); stay on whole steps,
with half steps (`0.5`, `1.5`) only to centre something optically inside a control. Named steps
(`tight`, `inset`, `list`, `section`, as in `gap-inset` or `px-section`) say what the space is for.

**Elevation.** Three surfaces: the chrome (`surface-1`), the page (`surface-2`) and one raised step
(`surface-3`), in the same order in light and dark (`palette.test.ts` holds every light preset to
it). A modest chrome step reads best; a heavy slate or grey band does not, and the settings
groups keep their hairline, which blind rounds preferred to a softer one or none. One step for
every secondary surface: a card, a panel's block, a popover and a menu take `bg-card` or
`bg-popover` and the edge `border-edge`; a row that opens or acts (a tool row, an update, the
files-changed row) takes the firmer `border-edge-action`. A plain divider stays `border-border`.
`shadow-raised` for a card on a surface, `shadow-overlay` for what floats (a menu, a popover, a
toast), `shadow-modal` for a modal dialog over the scrim (History, a confirm), `shadow-composer`
for the composer slab.

**Selection and focus.** The `row-cursor`, `choice-selected`, `focus-ring` and
`focus-ring-inset` utilities in theme.css, as described under Look. In the sidebar the open
thread's row takes `choice-selected` and its workspace's line the quieter
`bg-sidebar-row-active`, so the deepest current place reads strongest.

**The drift check.** `node tools/design-tokens/check.mjs` (in `bun run lint`) holds
`apps/web/src` to the tokens, the type scale, the ellipsis, sentence case and no coloured left
borders; its messages say what to use instead. Its [allowlist](tools/design-tokens/allowlist.json)
only shrinks: move a file onto the tokens, then run the check with `--write`.

## Voice

- Plain and short. Sentence case. Buttons are verbs ("Create branch", "Open PR").
- One word set per action, on every surface: an approval's verbs and receipts live in
  `thread/request-model.ts`. A failed step offers "Retry". A search that finds nothing says "No matches".
- An ellipsis (…) ends a button or item only when it asks for more before acting ("Always allow
  this rule…", "More…"), and a placeholder ("Message…").
- A short empty state is a fragment without a full stop ("No files yet", "Nothing needs you"); one
  that goes on to say what to do is sentences, with full stops.
- An empty view is `EmptyState` (`components/empty-state.tsx`) on every surface. Never a row of
  empty groups where one line would say it.
- Say what happened and what the user can do; no blame, no exclamation marks.
- Times are 24-hour only, from `formatStamp` and `formatDay` in `apps/web/src/lib/time.ts`
  (`gram/clock-24h` holds the web app to it). Relative times (`5m ago`) stay; durations in the
  largest sensible unit.
- No invented data in docs or mocks: real names from the code, or a bracketed gap such as
  `[Workspace name]`.

## Not Gram

Gradients and glows; emoji as icons; everything in a card; a second accent colour; hex colours
instead of tokens; centred layouts for app screens; drawn device status bars.

## Where it lives

- Theme source: `@gram/themes` generates
  [themes.css](apps/web/src/styles/generated/themes.css) (regenerate with `bun run test -u`).
- Components: [apps/web/src/components/ui](apps/web/src/components/ui/) (alert, badge, button,
  button group, collapsible, context menu, select, switch, tabs and tooltip).
- Mock tokens: [docs/design/mocks/tokens.css](docs/design/mocks/tokens.css), generated from the
  theme by `bun run mocks:tokens` and checked by the tests, so a mock wears the same palette.
- Mock skills: [design-brief](.agents/skills/design-brief/SKILL.md),
  [mock-build](.agents/skills/mock-build/SKILL.md) and
  [mock-review](.agents/skills/mock-review/SKILL.md); the loop is in the
  [mock-first playbook](docs/orchestration/playbooks/mock-first.md).
