# Companion summon and voice: handoff

[Brief](brief.md) · [Decisions](decisions.md) · [Approved page](v1.html)

## Target

`v1.html`, direction **A Level ring** for listening, and the summon flow as drawn:

- One key, or `gram --companion=summon`, brings the chat over the app in front with the input
  ready. The same key or Escape puts it back.
- Push-to-talk: hold a key, speak, let go, and it sends. The ring shows on the icon while the
  microphone is open, with a still version for reduced motion.
- Spoken replies are off by default.

## Decisions

- The per-OS key plan in `brief.md` stands: Hyprland custom-event binds and the CLI, Electron's
  `globalShortcut` elsewhere, no portal.

## Parts

- Summon: `companion-global-keys.ts`, `companion-keys.tsx`, the shell's `keys.ts`.
- Voice and the ring: `companion-voice.ts`, `companion-say.tsx` (new ring, no kit match).

## Deviations allowed

The key chosen per OS where a compositor reserves it. Not allowed: listening without the ring
showing.

## Gaps

None.
