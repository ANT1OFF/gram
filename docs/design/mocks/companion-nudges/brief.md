# Companion nudges

## Problem

The companion drops every reply and ask out of the icon the same way, whatever the person is
doing. It talks over a screen share, a meeting or a fullscreen video, and after a break there is no
quick way to see what happened. The icon also sits on top of whatever is under it.

## Who and where

The person running the desktop companion (Ctrl+Alt+6) on their own machine, Hyprland or macOS,
in one workspace or All workspaces.

## Must show

- Three urgency levels:
  - urgent (an ask, an approval, a failure that blocks work): a short drop from the icon, plus an
    optional system notification;
  - normal (finished work, a reply): the badge and the hover hint only;
  - quiet (progress): Activity only.
- Do not disturb from the companion's right-click menu and the tray, for 30 min, 1 h, until
  tomorrow 08:00, or until turned off. The icon shows it is on.
- Quiet moments (fullscreen app, screen shared or recorded, meeting app, do not disturb): urgent
  items wait in a queue, the icon counts them, and they drop when the quiet ends.
- While you were away: after idle, one card with what changed, grouped by outcome
  (needs you / done / failed), with workspace names in All workspaces.
- Getting out of the way: the icon fades when the cursor comes near, steps aside from a window
  dragged under it, and hides over a fullscreen app.

## Out of scope

The icon's artwork, the dropdown's contents, the setup page, Activity's own layout.

## Open questions

- Away threshold: 10 min idle before an away summary is offered (default).
- Meeting apps default list: Zoom, Teams, Meet in a browser tab is not detectable, so the list is
  window classes: `zoom`, `teams`, `Slack` huddle is not separate. Default: `zoom`, `teams-for-linux`,
  `Microsoft Teams`, `Webex`, editable in Customize.
- System notification for urgent items: off by default, a switch in Customize.
