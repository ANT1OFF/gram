# Note on selected text

Written by the design-brief skill before the first version. Keep it short; it is what the mock is
checked against.

## Problem

Reviewing a worker's doc, a plan, a reply or a file means paraphrasing the line you mean ("the bit
about real timers in e2e…"). Diff lines can take a note for the agent and Preview elements can be
picked, but no doc, plan, transcript or file view acts on a text selection.

## Who and where

Anyone reading in a thread: a published doc or plan (Docs panel), an agent's reply in the
transcript, or a file preview in Files. They select a passage and want to point the agent at it.

## Must show

- The selection, and the affordance it offers: "Note for the agent".
- Where the note is written, with the quoted passage visible while writing.
- The result: a chip in the composer's existing row beside diff comments (icon, source, note on
  hover), sent with the next message and removable with ×.

## Out of scope

- The chip row itself and how notes are sent (they follow diff comments: one tray, with the
  quote, its source and the note in the message).
- Notes on diff lines (they exist) and on Preview elements (picks exist).
- Notes that persist on the doc after sending, or reach GitHub.

## Open questions

- Where the note is written: over the selection (A), in the composer (B), or in place under the
  passage (C). Default: B, as it keeps one tray and puts no new surface over what is being read.
- Whether a note may be empty (a bare quote). Default: yes in B, as the typed message can carry it;
  A and C require text, like diff comments.
- Keyboard: a shortcut for "Note for the agent" on a selection. Default: none in v1; the pill is
  focusable after the selection.
