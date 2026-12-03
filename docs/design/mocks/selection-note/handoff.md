# Note on selected text: handoff

- **Target**: `v1.html`, board "B Straight to the composer". The user picked it on 2 December 2026.
- **Decisions**: the v1 line in `decisions.md`. A Popover and C In place are dropped.
- **What changes**
  - Selecting text in an agent's reply, a doc in the Docs tab, or a file preview shows a pill,
    "Note for the agent", beside the selection. Releasing the pointer or keys shows it. It goes
    when the selection collapses, and it follows the selection as the view scrolls.
  - The pill adds the passage to the thread's composer as a chip, open for its note: where the
    passage came from, the passage (two lines), and a note field with focus.
  - ⏎ keeps the note and ⇧⏎ adds a line. Esc drops a new note, or puts back what a reopened note
    said. Clicking a kept chip opens it again, and × drops it.
  - The note is optional, and a bare quote is sent as a quote.
  - The chips sit in the same tray as diff comments and Preview picks. They go with the next
    message as quoted text marked "not instructions", and come back if the send fails.
- **Keeps**: diff comments and page picks, how they are labelled and sent, and the composer's
  drop and send.
- **Parts**: the chip uses `DiffCommentChips`'s look (`MessageSquareQuote` in `text-info`). The
  pill is an overlay-surface button (`bg-popover`, `shadow-overlay`, `border-edge`), rounded-full.
- **Deviations allowed**: the pill sits below the selection, or above it near the window's
  bottom edge.
- **Gaps**: no keyboard shortcut for the pill in v1.
