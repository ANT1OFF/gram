# Companion summon and voice

## Problem

The companion sits in a corner but only answers when you reach for it with the pointer. Make it
summonable from any app with one key, and talkable with push-to-talk, so it works like a
companion rather than a window.

## Who and where

One developer on their own machine: Linux with Hyprland on Wayland (where Electron's
`globalShortcut` does nothing), and macOS (where it works and the microphone needs permission).

## Must show

- Summon: one key brings the companion's chat over the app in front, focused, input ready.
  The same key or Escape puts it back.
- Push-to-talk: hold a key, speak, let go, it sends. The words appear in the input as you speak.
- A listening state on the icon while the microphone is open, with a still version for reduced
  motion.
- Spoken replies (off by default): the first sentence or two of a reply, read aloud.

## Design note: keys per OS

| Where                     | Summon                                    | Push-to-talk                                     |
| ------------------------- | ----------------------------------------- | ------------------------------------------------ |
| macOS, Windows, X11       | Electron `globalShortcut`, a setting       | Global press summons and starts; release is the  |
|                           |                                           | key-up in the now-focused companion window       |
| Hyprland (Wayland)        | A Hyprland bind emitting a custom event   | Press bind emits `talk-start`, release bind      |
|                           | Gram already watches (`custom>>gram-…`)   | (`release`) emits `talk-stop`: true hold         |
| Other Wayland compositors | Bind `gram --companion=summon` in the     | `--companion=talk` toggles (start, then send)    |
|                           | compositor's own shortcut settings        |                                                  |

- **Hyprland:** the companion already reads Hyprland's event socket (for monitor changes). A
  bind using Hyprland's `event` dispatcher writes `custom>>gram-companion:summon` there, so a
  press reaches Gram at once with no process spawned, and press and release are both seen. Gram
  ships no config edits: the docs carry a snippet.
- **XDG GlobalShortcuts portal:** considered and left out. Under Hyprland the portal still needs
  the same hand-written bind (xdg-desktop-portal-hyprland has no assign dialog), and Electron's
  `globalShortcut` over the portal reports presses only, so it can't do push-to-talk. GNOME and
  KDE users can bind the CLI command instead.
- **CLI:** `gram --companion=summon|talk|talk-start|talk-stop` goes through the existing
  second-instance path, so any launcher or compositor can call it. Slower (a process start), so
  it is the fallback, not the Hyprland route.

## Design note: voice

- Built on the existing local dictation (`voice.enabled`, `useDictation`, the speech utility
  process). Nothing new is downloaded; a missing model sends the user to Settings › Voice input.
- On macOS and Windows the companion window lives in the app's process and already reaches the
  speech bridge. On Linux the companion is its own process: it gets its own speech host (same
  installed models, read from the app's data dir passed over the boot pipe), and allows
  `media` (audio only) for the app's origin, which it now refuses.
- Push-to-talk drives the same `startProvisionally` / `confirm` / `stop` the composer's hold key
  uses; on release the committed text is sent instead of left in the draft. In the open chat,
  the existing hold key (`composer.dictate`) works too.
- Spoken replies: a new setting `voice.speakReplies`, off unless turned on. It reads the first
  one or two sentences of each new reply (markdown stripped, code skipped, at most about 200
  characters) with the system's speech synthesis (`speechSynthesis`). Linux needs
  speech-dispatcher for a voice; without one the setting says so.

## Out of scope

- Wake words, always-on listening, cloud speech or cloud voices.
- Editing the user's Hyprland config.
- A new icon design: the listening state is drawn on the current Pebble.

## Open questions

- A or B for the listening state.
- Default keys on macOS: summon `Ctrl+Option+Space`, talk `Ctrl+Option+V` (both settings).
