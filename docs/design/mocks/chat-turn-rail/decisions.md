# Chat turn rail: decisions

One line per review round: what was asked, what changed, in which version. The mock-review skill
keeps this; the build reads it with the approved version.

- 2026-12-03 · v1: the user picked **A Fisheye** from three directions (A Fisheye, B Scrubber, C Outline).
- 2026-12-03 · build: the "in view" ticks (a step brighter for the turns on screen) are left out, so the rail re-renders only the two marks that hand over the current turn as the transcript scrolls; the hover card is Gram's own tooltip (`Hint`), two lines, rather than a raised card; and the card says "Prompt 41 of 64" (with "loaded" while earlier history isn't), "Chapter" for a chapter.
