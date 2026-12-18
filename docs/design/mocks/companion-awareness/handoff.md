# Companion awareness: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v1.html)

## Target

`v1.html`, direction **B Footnote**, with its Ask card, Customize and Settings boards:

- What you're in shows as a note under each sent message, never as a chip in the box.
- "Look at this" is a button behind the box's + (it sat in the dropdown's header on the page).
- The line under the input says what goes with the message ("Sends what you're in", or the app
  with its title hidden), and offers "Not this time".

## Decisions

- A typed request to look doesn't send at once: the picture waits as a chip, the text stays, and
  the next Enter sends both.
- "Looks allowed in this thread · Stop" sits under the input once a thread is allowed.
- The ask card says the picture is of that window alone and is deleted when the turn ends, or
  kept with "Keep pictures" on. Settings has "Keep pictures", off by default.

## Parts

- Footnote, the line under the input and the waiting chip: `companion-look.tsx`.
- What's sent and when: `companion-awareness.ts`, `packages/contracts/src/companion-awareness.ts`,
  the shell's `awareness*.ts`.
- Settings rows: `apps/web/src/settings/companion-awareness-section.tsx` (`switch`, `button`).
- Ask card: `companion-asks.tsx` (new card, no kit match).

## Deviations allowed

Real app and window names and their lengths. Not allowed: sending a picture or a title without the
line under the input saying so, or a default that keeps pictures.

## Gaps

None: the page's sample apps and titles are replaced by the window the person is in.
