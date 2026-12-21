# Summon and talk to the companion from any app

Two keys reach Gram's desktop companion from whatever app is in front:

- **Summon** opens the companion's chat over that app, its input focused and ready to type.
  Pressing it again, or Escape, puts the chat back and hands the keyboard back to the app you
  were in, where the desktop allows it.
- **Hold to talk** opens the chat and listens while you hold it. Let go and what you said is sent.
  While the microphone is open an accent ring around the companion's icon follows your voice.

Talking uses Gram's local voice input (Settings › Voice input), so nothing leaves your computer.
The first time, fetch the speech model there. The companion's own push-to-talk also answers the
dictation key (Settings › Keyboard, "Dictate: hold to talk") while its chat has the focus.

In the chat, Enter sends and keeps it open for a follow-up, Shift+Enter starts a new line, and
Ctrl+Enter (⌘Enter on macOS) sends and puts the companion away, handing the keyboard back. Holding
Enter down sends once. If a send fails after the companion was put away, its words are back in the
box with why the next time you open it, and nothing is sent again by itself.

In Gram's own page the companion floats over the page, which stays where it was and keeps
working underneath; Escape puts the chat away and gives focus and your selection back to where
they were. Keys pressed in the companion don't reach the page's shortcuts. To have it take the
page's place instead, turn on **Hide the app behind it** with a right-click on the icon.

**Read companion replies aloud** (Settings › Voice input, off by default) has the companion say
the first sentence or two of each reply with your system's voice. On Linux that needs
speech-dispatcher with a synthesizer such as espeak-ng.

## macOS, Windows and X11

Gram registers the keys itself. The defaults are Control+Option+Space (summon) and Control+Option+V
(hold to talk) on macOS, Control+Alt+Space and Control+Alt+V elsewhere. Change or turn them off
with a right-click on the companion's icon, under **Keys from any app**: click a key, then press
the new chord; Backspace turns it off. A chord the other key already has is refused, and a key
another app holds says so beside it. The companion's window holds the keys only once it has the
setup you chose in the app's window, and lets them go when it closes.

- These keys report only the press, so "hold to talk" listens from the press and sends when you
  let go inside the companion's window, which has the focus by then. A quick tap keeps it
  listening instead; press the key again to send.
- On macOS, the first time you talk, macOS asks for microphone access for Gram.

## Wayland

Wayland doesn't let apps take keys for themselves, so you bind them in your compositor. Gram
ships no change to your configuration.

### Hyprland

Gram listens on Hyprland's event socket for its own custom events, so a bind reaches it at once
and Gram sees both the press and the release: a true hold to talk. In a Lua configuration
(Hyprland 0.55 and later), add to your bindings:

```lua
hl.bind("SUPER + CTRL + SPACE", hl.dsp.event("gram-companion:summon"))
hl.bind("SUPER + CTRL + V", hl.dsp.event("gram-companion:talk-start"))
hl.bind("SUPER + CTRL + V", hl.dsp.event("gram-companion:talk-stop"), { release = true })
```

In a `hyprland.conf` configuration:

```ini
bind = SUPER CTRL, SPACE, event, gram-companion:summon
bind = SUPER CTRL, V, event, gram-companion:talk-start
bindr = SUPER CTRL, V, event, gram-companion:talk-stop
```

Pick any keys you like. To keep the companion above other windows, add a window rule for its
title, `Gram companion`, that floats and pins it.

### Other compositors

Bind a command in your desktop's keyboard shortcut settings (GNOME, KDE, sway):

| Command                       | Does                                                 |
| ----------------------------- | ---------------------------------------------------- |
| `gram --companion=summon`     | Summon, or put back                                  |
| `gram --companion=talk`       | Start listening; press again to send                 |
| `gram --companion=talk-start` | Start listening (for a compositor with key-up binds) |
| `gram --companion=talk-stop`  | Send what was heard                                  |

Use the command your launcher runs Gram with: the AppImage's path, or `gram` where it is on your
`PATH`. Each press starts a short-lived process that hands the command to the running app, so it
is a little slower than Hyprland's event.
