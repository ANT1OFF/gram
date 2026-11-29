# Hosted orchestrators in the sidebar

The options, their costs and their security boundaries are in
[the design note](../../hosted-orchestrators-in-sidebar.md). The mock draws what a person sees.

## Problem

"Ideally I would want to have [the hosted server's] orchestrator in the sidebar next to my local
orchestrator. So it's just seamless."

Today a hosted server's workspace opens only from Settings → Machines → Hosted servers → Open, in a
window of its own (the site window). It isn't in the sidebar, nothing in the main window says it
is running or asking, and switching between a local and a hosted orchestrator means switching
windows.

## Who and where

A person signed in to a hosted server in the desktop app (Settings → Machines → Hosted servers),
with one or more workspaces there, who also has local workspaces. They meet it in the sidebar,
the main pane when they open one, and the Workers tab.

## Must show

- The sidebar with local and hosted orchestrators together, and how a hosted one is told apart:
  the server's mark (its `logo_uri`, else the first letter of its `name`, as a worker machine from
  that server is already drawn) and its name.
- Opening one: what fills the main pane, what the title bar says, and that it is the server's
  view, not this machine's.
- The states that differ from a local orchestrator:
  - **signed out**: the sign-in expired or was never made on this computer;
  - **unreachable**: the server doesn't answer;
  - **its machine asleep or starting**: the workspace's own machine is paused, or waking after the
    person opened it (`WORKSPACE_MACHINE_NOT_RUNNING`, then `/machines/on-demand/status`);
  - **spend cap reached**: the server refuses new work, in its own words.
- Where its workers show, since they run on the server's machines.

Names are the mock's own: local workspaces `gram` and `dotfiles`, hosted workspaces `platform` and
`billing-api` on a server named `[Server name]` at `[server.example]`.

## Out of scope

- Signing in for the first time (Settings → Hosted servers, already built), lending this computer
  (built, `hosted-device`), and moving a thread (built, `hosted-send-and-move`).
- The hosted server's own pages beside Gram's (its policies, members, billing).
- Phone layout: the hosted server's own site is the phone's way in.

## Open questions

Defaults picked; each is an open decision in the design note.

- Hosted workspaces show in the sidebar as soon as the person is signed in. Default: yes, with a
  per-server switch in Settings → Hosted servers to hide them.
- What the sidebar may show about a hosted workspace: its name, whether something runs or asks,
  and counts. Never a thread title, a message or an ask's words. Default: counts only.
- The site window stays: "Open in its own window" in the row's menu. Default: yes.
