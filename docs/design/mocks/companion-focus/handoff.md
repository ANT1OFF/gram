# Companion focus mode: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v1.html)

## Target

`v1.html`, direction **A Focus in the Workspace menu**: a focus is picked where a workspace is,
and while one is on, the chat shows that source's items at the top with the orchestrator's talk
under them.

## Decisions

- The items and the source on the page ("Ops desk") are made up; real ones come from the
  person's own sources.
- Which focus is on is the person's local choice. Nothing in the tree picks one by default.
- A focus only reads: a change in the source asks first.

## Parts

- Picking and adding a focus: `companion-focus-add.tsx`, `companion-workspace.ts` (the tray's
  and Customize's choices, `menu` → `context-menu`).
- The items: `companion-focus-panel.tsx`, `companion-focus-slot.tsx` (new panel, no kit match).
- Which thread a focus talks to: `companion-focus-thread.ts`, `companion-focus.ts`.

## Deviations allowed

Real item counts and title lengths. Not allowed: a focus on by default, or one picked for the
person.

## Gaps

None.
