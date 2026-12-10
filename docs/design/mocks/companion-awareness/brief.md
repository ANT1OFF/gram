# Companion awareness: brief

**Problem.** The companion talks to the orchestrator without knowing what the person is doing on
their screen. They have to say "I'm in Firefox on PR #1188" or paste a screenshot by hand.

**Who and where.** The person using Gram's desktop companion (its own small window over the
desktop), from the companion's chat dropdown, its right-click Customize popover, and Settings in
full Gram.

**Must show.**

- Ambient context: what the companion will send with the next message ("Firefox — PR #1188 ·
  private screen for agents"), how the person sees it before sending, how they drop it for one
  message, and how it reads afterwards in the sent message.
- Redacted: an app on the deny-list shows the app only ("1Password", title hidden).
- "Look at this": the control, the looking mark while the capture runs, and the capture attached
  to the message as an image chip the person can remove before sending.
- The first look in a thread asks with a card: Allow in this thread, Just this once, Don't.
- Settings in Customize (compact) and in Settings (full, with the deny-list).

**Out of scope.** Capturing on a timer or in the background (never), the private agent screen
from #1188, any change to how messages render in full Gram.

**Assumptions (defaults picked).**

- Ambient context is on by default; "look at this" asks once per thread.
- The capture is the focused window other than the companion; "whole screen" is a second choice
  in the control's menu, not the default.
- The deny-list starts with password managers (1Password, Bitwarden, KeePassXC, Proton Pass) and
  is a list of app names the person can edit.
- Asking ("look at my screen") triggers the same capture and the same card; the agent can't take
  one by itself.
