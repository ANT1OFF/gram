# A hosted server's orchestrators in the sidebar

[Up: other machines](../MACHINES.md) · [Mock](mocks/hosted-in-sidebar/brief.md) ·
[Lending this machine](personal-device.md)

Status: design decided on 29 November 2026. Johan picked **A Mixed** and **On** for the sidebar
switch ([decisions 1 and 2](#9-decisions)); [mock v2](mocks/hosted-in-sidebar/v2.html) draws A alone.
The build follows the order in [section 8](#8-recommendation): step 1 (the rows, opening the
site window) is built, and steps 2 and 3 (the pane presentation, `chrome: "pane"` and
`workspace_pane_pages`, and the pane in the main window) are [as built](#the-pane-as-built). The
status read and inward navigation are still to come.

A person signed in to a hosted server in the desktop app can open that server's workspaces only
from Settings → Machines → Hosted servers → **Open**. Each opens in a window of its own (the site
window). They asked for those orchestrators "in the sidebar next to my local orchestrator, so
it's just seamless". This note maps what exists, names the ways to get there with what each costs
and trusts, and recommends one. [The mock](mocks/hosted-in-sidebar/v1.html) draws three
directions.

## Contents

1. [What exists](#1-what-exists)
2. [Two questions](#2-two-questions)
3. [Opening one: the options](#3-opening-one-the-options)
4. [What the sidebar needs to know](#4-what-the-sidebar-needs-to-know)
5. [The states that differ from local](#5-the-states-that-differ-from-local)
6. [Where its workers show](#6-where-its-workers-show)
7. [Security boundaries](#7-security-boundaries)
8. [Recommendation](#8-recommendation)
9. [Decisions](#9-decisions)

## 1. What exists

**The sidebar** is `OverviewSidebar` (`apps/web/src/orchestration/overview-sidebar.tsx`), mounted
by `app-shell.tsx`. `Orchestrators()` maps each `WorkspaceState`
(`packages/contracts/src/workspaces.ts`), from the local server's `workspace.list` through
`useWorkspaces()`, to a `WorkspaceRow`. The workers under it come from the orchestrator's ledger
(`orchestrator.ledger`, `orchestrator.watchLedger`) joined with the threads store. Rows group by
state into Orchestrators, Solo threads and At rest ([DESIGN.md](../../DESIGN.md)). While the
Workers tab is open, a workspace's workers fold to one "N in Workers" line whose chevron leads to
the tab. Everything the sidebar lists comes from this machine's own server.

**Another machine** already has a mark: `MachineMarker` (`apps/web/src/thread/machine-marker.tsx`,
logic in `machine-mark.ts`), the server glyph and the machine's name at a row's edge. Its
`hosted?: { name, logo }` already draws a worker sent to a hosted server's machine by that
server's `name` and `logo_uri`, else the first letter of the name.

**A hosted server** is known to the app's main process, never to a renderer
(`packages/shell/src/modules/device/`):

- its discovery document (`/.well-known/gram-hosted`, `HostedDiscovery` in
  `packages/contracts/src/device.ts`), every address held to the server's own origin;
- a sign-in: OAuth with PKCE in the system browser, a refresh token bound to a device key
  (DPoP), kept in the keychain, with access tokens narrowed to one scope each;
- the person's workspaces there, `GET workspaces_endpoint`:
  `[{ id, name, organisation, role, devices }]`. There is **no call for a workspace's live
  state**: nothing says whether its orchestrator runs or asks, how many workers it has, or whether
  its machine is asleep;
- the calls this machine already makes there: sent work (start, wait, message, stop), moving a
  thread, worker machines, its asks ([EMBEDDING.md](../EMBEDDING.md#a-desktops-asks-for-a-hosted-server)),
  and the model route.

**The site window** (`site-window.ts`, [as built](personal-device.md#the-hosted-site-window-as-built))
loads `workspace_pages` + the workspace's id: the server's own pages, with Gram's web app mounted
in them. It has a partition of that server's alone, refuses every permission, device and
download, keeps off-origin pages behind the link-trust prompt, is left out of every all-windows
loop, and its preload gives the page one call, `turnGrant`. Its sign-in is the site's own cookie in
that partition. gram#1116 adds a one-time handoff: a server that names `site_session_endpoint`
gets `POST {workspaceId}` with a `site:session` token, answers a one-time DPoP-bound token, and the
window's first request carries it, so the window lands signed in.

**Mounting Gram's web app** (`mountGram`, [EMBEDDED_WEB_APP.md](../EMBEDDED_WEB_APP.md)) takes
the whole page, once per page, and authenticates by the page origin's cookies; no token goes into
Gram's UI. `shell.threads: "hidden"` empties the sidebar's lists but keeps the sidebar. There is
no presentation without Gram's own sidebar and title bar.

## 2. Two questions

"In the sidebar" and "seamless" are two questions with separate answers:

1. **What the sidebar shows** about a hosted workspace, and where (mixed among local ones by
   state, or in a section of its server's). That needs a new read from the server.
2. **What opening one does**: draw it in the main window's pane, or open the site window. That
   decides whose code draws it and what the main window must host.

## 3. Opening one: the options

### O1. The server's view in a pane of the main window

Main attaches a `WebContentsView` to the main window over the main pane's bounds and loads the
server's page in it, with the site window's partition, preload and rules unchanged and the
gram#1116 handoff for its first load. The local renderer only reports the pane's bounds and which
workspace is open; it never sees the view's content.

- **Cost.** Medium. Main keeps the view's bounds, focus and visibility in step with the
  renderer's layout (sidebar width, panel toggle, window resize). A native view draws over the
  renderer, so every local overlay that crosses the pane (the palette, the Inbox, a menu or a
  dialog) has to hide the view, or a still image of it, while it is open. The server needs a pane
  presentation: Gram's web app mounted without its own sidebar and title bar, a new mount option
  (`chrome: "pane"`, say) and a discovery field naming that page (`workspace_pane_pages`).
- **Look.** The server's build of Gram, so it may be another release than the app. The pane takes
  the app's palette through the mount's `appearance: "device"` and a theme passed in the address,
  or it keeps the server's.
- **What it keeps.** Every hosted feature the server has (its environments, its machines, its
  words for a cap) shows as the server ships it. Nothing in the app has to track the server's
  release.

### O2. The app's own UI over the server's API

The app's bundled web app, in web contents of its own, talks to the hosted workspace through a
connection main makes and authenticates. This is what the lending design first described
([step 4](personal-device.md#sign-in-and-see-hosted-workspaces)) before it was built as the site
window.

- **Cost.** High. Gram's RPC and socket aren't a contract between releases, and a hosted server
  ships a pinned commit, so the app's bundle would have to speak every server's release. The
  server's front signs people in with its own identity on every request and socket; it would have
  to take the app's DPoP tokens there too. The server's own pages and its shell additions
  wouldn't exist in the app's UI.
- **What the app may do.** Main would hold a `workspace:<id>` token that does anything the person
  can do in that workspace, and relay a full RPC for it. That is a much wider power than any call
  the app makes there today.
- Drawing hosted data in the **local window's own renderer** is ruled out whatever else is chosen:
  it would share a renderer with the local server's RPC (terminal input included) and the full
  bridge ([T18](personal-device.md#7-threat-model)).

### O3. The sidebar as a launcher, the site window as today

The sidebar lists hosted workspaces with their state (section 4), and opening one opens or
focuses its site window.

- **Cost.** Low: the status read and a call to `openSite`. The site window, its rules and
  gram#1116 are reused as they are.
- **What it isn't.** Seamless: the work is in a second window with the server's own navigation,
  and the main window's title bar, panel and keys don't reach it.

## 4. What the sidebar needs to know

Every option needs the same new read, since nothing lists a workspace's state today:

- `workspace_status_endpoint` in discovery, on the server's origin; the app asks
  `workspaces:status` only of a server that names it. Main reads it for every signed-in server
  whose workspaces are shown, as a long poll or a stream, at most once a minute while nothing
  changes.
- Its answer per workspace, counts and fixed states only:
  `{ id, state: "running" | "asks" | "idle", working, asks, machine?: "asleep" | "starting" | "ready", paused?: { reason } }`.
  `reason` is the server's own short words for a refusal of new turns (a spend cap), drawn as
  plain text on one line with hidden codes shown as codes, as the device's dialogs do.
- No thread title, message, ask text or worker name, unless the person chooses to list a hosted
  workspace's workers ([section 6](#6-where-its-workers-show)).

Main passes the renderer what the sidebar draws and nothing else, beside the workspace names it
already gives Settings. The server learns from these reads when the app is open, which it doesn't
today unless the person lends this computer.

## 5. The states that differ from local

| State                | How the app knows                                                   | The sidebar row                               | Opening it                                                             |
| -------------------- | ------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------- |
| Signed out           | Main's sign-in has ended (a refused renewal, a sign-out, none here) | The server's mark and "signed out"; no counts | The pane says so, with **Sign in again** (the system browser, as now)  |
| Unreachable          | The status read fails                                               | The struck server glyph and "unreachable"     | "Can't reach [server]", when it last answered, **Retry**; work goes on |
| Its machine asleep   | `machine: "asleep"`                                                 | Grey dot, "asleep"; At rest unless it asks    | Opening wakes it, as the server's view already does                    |
| Its machine starting | `machine: "starting"`, or the view's own start after opening        | Hollow dot, "Starting…"                       | The server's view: "Starting [workspace]'s machine", messages wait     |
| Spend cap reached    | `paused.reason`                                                     | Hollow dot (waiting on a limit), "spend cap"  | The server's view, new turns paused in the server's words              |

Signed out and unreachable are the app's own to draw: the pane has nothing to load. The machine and
the cap are the server's view's, as they are in the site window today; the sidebar only reflects
them. None takes a status colour: a hollow ring already means waiting on something outside, and
an offline server takes the struck glyph in the text colour, as an offline machine does.

## 6. Where its workers show

A hosted workspace's workers run on the server's machines, under its orchestrator there, so the
only full list of them is the server's.

- **Folded (default).** The workspace's row folds its workers to "N in Workers", as a local one
  does while the Workers tab is open, and the chevron opens the pane at its Workers tab. The
  sidebar needs only the count. Opening a tab in the pane is a navigation main makes for the view
  (the mount handle's `navigate`), through a short list of paths the view's preload accepts.
- **Listed.** The rows under it are its workers, each with its dot and edge words, as local ones.
  That needs worker titles and states from the server: agent-chosen text drawn in the local
  window, and a wider read than counts.

Either way a hosted worker never appears among local ones, and no marker repeats the server on
each worker row: the workspace's mark says it once.

## 7. Security boundaries

|                                           | O1 Pane                                                                                           | O2 The app's UI                                           | O3 Launcher                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------- |
| **Whose code draws it**                   | The server's, in its own web contents                                                             | The app's bundle, fed the server's data                   | The server's, in its own window |
| **Origin and partition**                  | The server's origin, its partition, as the site window                                            | A local origin of its own, a partition of its own         | As today                        |
| **Credentials in the view**               | The server's cookie from the one-time handoff; no app token                                       | None in the view; main holds a `workspace:<id>` token     | As today                        |
| **What main does on the person's behalf** | Reads status; asks `site:session` once per view                                                   | Relays every call the person could make in that workspace | Reads status                    |
| **What the local renderer sees**          | Names, counts, fixed states, a cap's one line                                                     | As O1, plus the view's own process                        | As O1                           |
| **New attack surface**                    | The view inside the main window: overlays, focus, a fake local control drawn by the server's page | A cross-release RPC client and a token relay              | The status read                 |

Held in every option:

- The view (pane or window) is never given the local server, its cookie, the full bridge or any
  decision; its preload stays the site window's, plus navigation inward.
- No token reaches a renderer. The handoff token rides only the first request's headers.
- The status read is read-only and narrowed to `workspaces:status`; the sidebar can't send,
  answer or stop anything there.
- In a pane, a page the server draws sits beside Gram's own chrome, so it could draw something
  that looks like a local control. Decisions stay in windows main draws, as for lending, and a
  click in the view can't reach the local window's handlers.

## 8. Recommendation

**A Mixed, opened in a pane (O1), workers folded to the Workers tab.**

- Mixed among local workspaces by state is the sidebar's one rule (what runs or asks first, the
  rest At rest), and the server's mark at the row's edge is how another machine is already told
  apart. A section per server (B) would be a fourth section and splits "what needs me" in two.
- The pane is the only option that is seamless without the app having to track every server's
  release. It reuses the site window's boundary and gram#1116, so the trust model doesn't move;
  the new work is the view's bounds and overlays in main and a pane presentation on the server.
- Folded workers keep the sidebar to counts, so no agent-written text from a server reaches the
  local window.
- O3 is the fallback and the first step: the status read and the rows ship first and open the site
  window; the pane replaces the window once it is built. "Open in its own window" stays in the
  row's menu.

Build order, each a pull request that ships on:

1. The discovery field, the status read in main and its scope, and the sidebar rows opening the
   site window (O3). A server without the field shows its workspaces with no state.
2. The pane presentation on Gram's web app (`chrome: "pane"` or what the review names), and its
   page named in discovery.
3. The pane in the main window: the view, its bounds, the overlays, inward navigation; the row
   opens the pane where the server names a pane page, else the window.

## 9. Decisions

1. **The direction: A Mixed** (Johan, 29 November 2026). B Server section and C Own window are
   dropped; C's launcher is A's first build step.
2. **Showing hosted workspaces in the sidebar: on by default** (Johan, 29 November 2026). It is a
   setting per server in Settings → Hosted servers, "Show in the sidebar", since the reads tell
   the server when the app is open. Signing in to a server is already a choice to see its work.

Still open, each with the default the build takes:

3. **Hosted workers.** Folded to the Workers tab, or listed in the sidebar. Recommended: folded.
4. **Needs you.** Whether a hosted workspace's asks join the sidebar's pill and the Inbox, or stay
   on its row's count. Recommended: on its row only for now. Joining them needs each ask's words
   from the server, the reverse of what the desktop's asks send.
5. **The pane's look.** The app's palette passed to the server's view, or the server's own.
   Recommended: the app's, so the pane matches the window around it.

## The pane, as built

- **The server's page.** `workspace_pane_pages` in discovery, on the server's origin; the page is
  it plus the workspace's id, and mounts Gram's web app with `chrome: "pane"`, which draws no
  navigation or title bar of its own ([EMBEDDED_WEB_APP.md](../EMBEDDED_WEB_APP.md#inside-another-apps-window)).
- **The view** (`site-pane.ts`). One `WebContentsView` per main window, made on the first
  `showPane` and kept while hidden; another workspace takes its place. It has the site window's
  partition, web preferences, preload, permission rules and turn grant, and its contents are marked
  as a decision window's, so the app's bridge refuses them. A new view asks for the one-time sign-in
  only after the person's own click or Enter in the app's page, as a window does; once that
  sign-in lands on the server's own page, main loads the pane page, and the view shows only once
  the pane page has loaded.
- **Its origin.** A window may go to any `https:` page, since its title then names the other host;
  the pane has no title of its own and sits under the app's, so it stays on the server's origin,
  and any other page goes through the link-trust prompt. A server whose site sends the pane
  elsewhere to sign in (another identity provider) shows in its own window instead.
- **Focus.** The view takes the keys as it first shows. Hidden for an overlay, it gives them back
  to the app's page only if it had them, and takes them again after only then.
- **Bounds.** The local page's `/hosted` route draws an empty box under the title bar and sends
  its box in CSS pixels as it moves (a `ResizeObserver`, the window's size). Main scales it by the
  page's zoom and holds it inside the window's content (`site-pane-bounds.ts`).
- **Overlays.** While a menu, listbox, dialog, toast, the auto-hiding sidebar or the dock's sheet of
  the local page crosses the box (`hosted-pane-cover.ts`), the page asks main to hide the view, and
  shows the workspace's name and the server's mark beneath. No still is drawn: a still would be the
  server's content in the local page.
- **The title bar** names the workspace and shows the server's mark, with none of a local
  workspace's controls. The local right panel stays the local one; the pane shrinks beside it.
- **Not yet.** Keys the pane has focus for go to the server's view, so ⌘B, ⌘K and the other app
  shortcuts act there until a click on the local page; there is no inward navigation (the Workers
  tab), and the pane keeps the server's look (decision 5).
