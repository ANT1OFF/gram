# Companion nudges: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v1.html)

## Target

`v1.html`, direction **A Drop card**, with "Out of the way" as drawn:

- An urgent item drops out of the icon as a card that can be answered there.
- Do not disturb lives in the right-click menu and the tray, with a clock mark on the icon.
- The away summary is one card, grouped by outcome.

## Decisions

- Resting the pointer on the faded icon for 0.7 s brings it back, so it can still be hovered
  and clicked.

## Parts

- Drop cards: `companion-drops.tsx`, `companion-nudges.ts` (new card, no kit match).
- Do not disturb: `companion-quiet.tsx`, `companion-quiet-store.ts`, the tray in
  `apps/desktop/src/main/companion-*.ts`.
- Away summary: `companion-away.tsx`.
- Fading out of the way: the shell's `ambient.ts` and `companion-avatar.tsx`.

## Deviations allowed

Real item text and counts. Not allowed: a nudge while do not disturb is on, or a card that acts
without the person's click.

## Gaps

None.
