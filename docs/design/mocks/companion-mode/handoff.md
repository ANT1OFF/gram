# Companion mode: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v3.html)

## Target

`v3.html` (approved 2026-11-27), built in a frameless desktop window of its own:

- At rest the window is the icon alone. A hover shows a glass hint naming the work under way,
  and nothing when nothing runs.
- A click opens the chat beside the icon, toward the side with room. The icon can be dragged
  anywhere, snaps gently to an edge and remembers where it was.
- A right-click opens Customize: background opacity, look, animations, workspace, reset size.

## Decisions

- No "Ask Gram" placeholder. The Pebble icon first; looks come from the kit (`kit.md`), now
  built as the skin picker and maker.
- Later rounds, recorded in `decisions.md` and the pull request: the box's buttons sit behind
  its +, status shows only in the top row, the talk stays open with the chat, and a dragged size
  holds.

## Parts

- Window, icon and drag: `companion-avatar.tsx`, `companion-position.ts`,
  `companion-window-fit.ts`, the shell's `geometry.ts` and `hyprland.ts`.
- Chat: `companion-shell.tsx`, `companion-say.tsx`, `companion-resize.tsx`.
- Customize: `companion-customize.tsx` (`switch`, `select`, sliders), skins in `skin-*.tsx`.
- Hint and top row: `companion-peek.tsx`, `companion-glyphs.tsx`.

## Deviations allowed

Real message lengths, the window's size caps, and the compositor's placement. Not allowed: hiding
or replacing the full app, or a chat that opens without the person's click or shortcut.

## Gaps

None.
