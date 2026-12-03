# Chat turn rail

## Problem

The rail of notches left of a thread's transcript (`ConversationRail` in
`apps/web/src/thread/table-of-contents.tsx`) jumps between prompts and chapters, but its marks
sit 24 px apart and wide, so a long thread's rail is a tall loose column that has to scroll, and
hovering it only brightens one mark and opens a one-line tooltip. In the user's words: "I much
prefer the ones in T3 Code that are tighter and with a nice hover effect."

## Who and where

Anyone reading a thread at a pane width of 60 rem or more with a fine pointer (the rail hides on
touch and in narrow panes, where Contents in the title bar does the same job).

## Must show

- Three directions, each in rest, hover and current (keyboard focus on a mark, the current
  turn marked) states, in light and dark.
- A long thread (64 turns, two chapters) and a short one (3 turns).
- The "Load earlier prompts and chapters" chevron above the marks.
- Prompt titles as the code makes them: the prompt's first 80 characters, cut with "…".

## Out of scope

- The Contents menu in the title bar, the narrow-pane and touch fallbacks.
- Which turns count as marks (prompts and chapters, as `chaptersOf` decides today).

## Open questions (defaults taken)

- Current turn colour: the accent, as DESIGN.md gives the accent to "the current place". Today it
  is a brighter grey.
- The hover preview shows the prompt and its position ("Turn 41 of 64"); a snippet of the reply
  would need the transcript to hand the rail more than titles, so it is left out by default.
- Hundreds of turns: the rail keeps scrolling with the current mark held in view, as today, at
  the tighter pitch it scrolls about a third as often.
