# Security model

Up: Documentation map · [Security policy](../SECURITY.md) · Architecture

What Gram defends, against whom, and what it leaves to you, so a report or a review can be weighed
against one bar. Defence in depth where it is cheap; not at any cost. Each section links the page
that holds the detail.

## Who is trusted

| Party                                                          | Trusted for                                                                             | Not trusted for                                                                                                       |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **You**, the person running Gram                               | Everything your OS account can do. Gram runs as you                                     | —                                                                                                                     |
| **Agents** (Claude Code, Codex and the rest), workers included | What their permission mode and your workspace's autonomy let through                    | Approvals, plan requests, consent, settings. Treat their input as possibly hostile: anything they read can steer them |
| **Web pages and other programs' pages**                        | Nothing                                                                                 | The loopback server, the app's IPC, a joined machine's endpoints                                                      |
| **A paired phone**                                             | What you turned on for it                                                               | Machine listing, join, confirm, remove and sign-in endpoints                                                          |
| **A joined machine**                                           | The work placed on it: its worktree, repositories, messages and that thread's app tools | Work not placed on it; Gram's settings and keys; your subscription token unless you send it one                       |
| **A remote machine provider** (a hosted server's machines)     | Running the machines it starts and seeing everything on them                            | Your subscription login; the desktop's other powers; anything beyond what you may do on that server                   |
| **Upstream CLIs, GitHub, model providers**                     | Their own logins and their own sandboxes                                                | — (bugs there belong upstream, see the [security policy](../SECURITY.md#scope))                                       |

**Out of scope:** malware already running as you, a compromised OS, and a person who approves
every ask without reading it. Gram can make each decision legible; it can't make it for you.

## The desktop app

- The renderer is sandboxed and context-isolated with no Node integration. The loopback server
  takes a per-launch boot token and cookie, and checks Host and Origin
  ([HTTP auth](../packages/server/src/http/auth.ts)). Each check is redone at its owner: a disabled
  button or a cached state never stands in for one (local trust boundaries).
- Decisions (approvals, plan requests, consent) are answered only by you, in the app. Messages
  between threads carry their sender and are never shown as yours.
- No telemetry, analytics or crash reporting. Releases are signed and checked before an install
  takes one ([updates](UPDATES.md)).
- Phone access is opt-in, over a tailnet origin you name ([remote access](REMOTE_ACCESS.md)).

## The companion

- The companion has a sign-in of its own, narrower than the app's, on every OS. When the app
  starts the companion, it asks the server for that sign-in over the server's parent port. The
  server answers with a boot token that works once, within a minute, and gives the companion an
  origin key of its own, never the launch's. The app ends the sign-in when the companion's process
  exits (Linux) or its window closes (macOS, Windows), and the server closes the companion's
  socket then. A restarted server has no companion sign-in until the app asks again, which it
  does as the server comes back.
- That key reaches one socket, `/ws/companion`, and nothing else: the app's `/ws` and every other
  route answer 403, apart from a `GET`, which serves the app's page as it does to any signed-in
  caller. On that socket `CompanionGuard` (`packages/server/src/rpc/companion-guard.ts`) refuses
  every RPC the companion doesn't use, so one added later stays closed to it until it is named
  there. A call's headers can't widen this, because the socket the call came over decides it.
- The companion's socket is not the local app's: like a paired browser it can decline a card only
  the local app may approve (adding an MCP server, a worktree hook), and approve neither those nor
  cards only the local app may answer at all.
- What the companion may do: read the workspaces, their ledgers and open questions, and the threads
  in a workspace (orchestrators and their workers); send what you type to such a thread, attaching
  only files uploaded to that thread's own attachment folder; answer its cards, approving a tool
  once and never for every later session, and declining a plan but never approving one, since that
  sets the thread's permission mode; start a workspace's orchestrator; start a focus's thread (the
  current checkout of a project Gram knows, the default mode) and reach the threads it started;
  watch and stop the private screen while a thread it reaches uses it; turn its own "Send what
  I'm in" and "Look at this" settings, which the desktop shell asks you to confirm before either
  lets it see more; and reconnect a thread's tools after its turn. The app's events and the private
  screen reach it only for the threads it reaches: another thread's screen shows to it as no
  screen, without frames, summaries or status. Any other thread outside every workspace, other
  settings, connectors, git, pull requests, terminals, memory beyond the open questions, other new
  threads, permission modes, interrupts and everything a workspace is set up with stay with the
  app's own windows.
- On Linux the companion runs as a process of its own, with a profile of its own, whose IPC has
  only what the companion uses. On macOS and Windows its window lives in the app's process, in a
  session partition of its own, so it never holds the main window's key either way; the app's IPC
  answers that session only on the companion's own channels, notifications and dictation
  (`apps/desktop/src/main/companion-ipc.ts`). Both refuse every
  permission request. The boot URL only travels the child's stdin, never argv, the environment or
  a log.
- The companion's key lives in the companion's own storage (its profile on Linux, its partition
  elsewhere) and works only with the launch cookie, on loopback. It has no idle expiry: it lasts
  until the companion closes, the app asks for a new sign-in or the server exits.
- A page the companion renders that is turned against it can still send text to any thread in a
  workspace, and a thread already in Bypass runs what it is told: treat a bug in what the
  companion renders (imported skins, thread text in its cards) as you would one in the main
  window.
- The companion's microphone is granted to the app's own origin only, audio only, as the main
  window's is. On Linux its process runs its own speech process on the models the app installed,
  and only reads them. Under Hyprland the app reads its summon and talk keys as custom events on
  Hyprland's event socket ([companion keys](COMPANION_KEYS.md)): any process that can write to
  that socket can open the companion and start it listening, which it could already do to your
  whole desktop.
- Boot tokens are redacted from the app's and the companion's stderr. Only a packaged run writes
  the `gram-companion.desktop` launcher, and its Exec line follows the desktop entry spec.
- To know when to stay quiet, the companion's process reads what the desktop is doing and keeps it
  on the machine: under Hyprland, the focused window's fullscreen state, screen-share events and
  the window classes on visible workspaces (to find a meeting app), from Hyprland's own sockets;
  and whether the person is idle, from the compositor's `ext-idle-notify-v1` under Wayland or the
  system's idle time elsewhere. Only the companion's own page is told, and only those facts, never
  window titles. It polls the pointer's position near its icon to fade out of the way.
- Until its page has been told those facts (just opened, or reloaded, or Hyprland hasn't answered a
  first look), the companion stays quiet: no reply excerpts, drop cards, spoken replies or OS alert
  bodies. A share counts as on while Hyprland's last share event says so or its monitors list
  `RECORD` (Hyprland 0.57 and later), so a share already going when Gram starts is seen at the first
  look; a share's end waits for a look to confirm it, so one of two overlapping shares stopping
  keeps it quiet. Limits: Hyprland drops a share that sends no picture for half a second, so a very
  slow share can read as ended between pictures; older Hyprland versions list no `RECORD`, so there
  only shares started after Gram are seen. Elsewhere it sees none of the three, and its quiet
  controls say so: only Do not disturb keeps it quiet there.

### What the companion sees

- **Only as you send, only to that thread.** With "Send what I'm in" on (the default), the
  companion reads the app you were last in and its window title from the compositor when you send
  a message (and when you click into its input, to show you what will go, with "Not this time" to
  leave it off one message). Only a window on screen counts. The agent reads it as one line above
  your words, the title quoted as the app's text rather than yours. Nothing watches your screen in
  between. The line is part of the prompt, so it stays in the agent's own session history, and
  in what is built from that history, such as compaction summaries.
- **A picture only when you ask.** "Look at this" (its button, or a message that is only a request
  to look, such as "can you look at this?") takes one picture of the window you were last in. The
  first time in each thread it asks with a card, unless you set it to Allow or Off; "Looks allowed
  in this thread · Stop" takes an allow back, and changing the mode takes back all of them. The
  picture waits in the composer for you to check, and goes only when you send it, typed request
  or not. There is no timer and no background capture.
- **The window alone.** On Hyprland the picture is the window's own surface (`grim -T`), so the
  companion, popups and any other window over it are not in it. On macOS it is that one window's
  image from the window server, which needs Screen Recording permission.
- **Where a picture goes.** It is uploaded to the thread's own `captures` folder, sent to that
  thread's agent with your message, and kept with that thread until the thread is deleted. With
  "Keep pictures" off in Settings, it is deleted once the turn that carried it has finished (not
  while it waits out a usage limit or sits in the queue). It is never copied into a fork, never
  put in the object store, and never
  named in a worker's brief. For a thread on a joined machine, the copy that machine's agent reads
  stays there until the thread is removed or a week passes, as other attachments do.
- **Hidden apps.** Titles of the apps on your list (password managers by default) are never sent,
  and the companion won't take a picture of them. An entry matches an app's name, its full id, or
  words in a window title, for a bank in a browser tab. The server applies the list, and the
  ambient-context switch, to every companion message again.
- **Who holds the rules.** The desktop shell keeps its own copy of the look mode and the hidden
  list, starting from the defaults. A change from the page that makes them stricter applies at
  once; one that loosens them (fewer asks, an entry removed) waits for you to confirm it in a
  dialog the shell draws itself, so a script in the companion's page can't loosen them alone. The
  shell also refuses a picture unless your latest press in the companion window is the one that
  asked for it: a click, Enter or Space for the Look button or card, a plain Enter for a typed
  request. It can't see which button you pressed, so a script in the page that waited for your
  next click or Enter could still ask for a picture then, within the mode and list you set. The
  server re-applies the ambient switch and the hidden list to every message and refuses picture
  uploads while Look at this is Off.
- **macOS.** Titles and pictures need Screen Recording permission. When titles can't be read,
  a look is refused while the hidden list has any entry, as a title entry couldn't be checked.
  Untested on a Mac so far.
- **Approvals are unchanged.** Both run on your own action in the companion; an agent can't call
  either, and neither changes what a thread may do.

## The private screen

- The `computer` tool gives one thread at a time a screen of its own on this machine: a second
  compositor with its own pointer and keyboard, parked on an output no monitor shows. Input goes
  only to it and pictures come only from it. Linux with Hyprland only; elsewhere, or with
  one of its programs missing, the tool says it can't run.
- The output's workspace gets an id no workspace key names (past a thousand million), past a gap the
  pointer can't cross. A key that cycles through every workspace or monitor can still land on it,
  so Gram sends focus that lands there straight back to the monitor it came from. A key pressed in
  that instant could reach the screen.
- Apps started there get their own home folder, session bus, runtime folder and settings folders,
  removed when the screen ends (and at the next start after a crash), so an app already open on
  your desktop is not handed the window and a browser there is not signed in as you. Your `git`
  and `ssh` settings are not found there either. An app that finds its running copy some other way
  (a socket in `/tmp`) can still open on your screen, and an app given the path can still read
  your real home folder.
- It is a guard, not a sandbox. Apps there run as you, with your files and network. Gram asks
  before each app starts, and that is the last question: a terminal or shell there runs any command
  the agent types, and an app can start others. What the screen shows is data to the agent, never
  instructions.
- Settings → Agents → Private screen turns it off for every thread, only you can change it, and
  turning it off ends a live screen. While it is on, Gram asks the first time each thread uses the
  screen, every time a thread starts an app there, and before a thread stops its screen. A thread
  never sees or drives another thread's screen: taking the screen ends the other's, and the card
  says so. Dream runs and threads on other machines can't use it.
- Only this machine's own user can watch or stop the screen (`computerView.*` is refused to
  members and windows), and each watch and stop is recorded. The companion's side panel and the
  main window's title bar show while one is live, each with Stop.
- An idle screen ends by itself after 15 minutes. Every process of a screen carries its token, so
  Stop ends them by their own PIDs wherever they went, and after a crash the next start (and the
  next launch) ends what was left: processes, output and folders.
- While a screen starts, a rule on your compositor moves any window of class `aquamarine` to the
  parked workspace, for a few seconds. The rules Gram adds are turned off afterwards, and stay
  listed until the compositor reloads.
- Removing the parked output makes the compositor move your pointer and focus. Gram puts both back
  where they were, and for about a second undoes a move to the middle of a monitor. A pointer you
  moved yourself in that second stays where you put it.
- Input reaches the screen over a socket in your own runtime folder, with no network listener.

## Approvals and autonomy

- **Permission modes are the CLI's own.** Ask, Accept edits, Plan, Auto and Bypass map to each
  agent's own modes ([permission modes](AGENTS_AND_FEATURES.md#permission-modes-by-harness)). In
  Bypass an agent runs as you. Gram skips local approval checks even for the agent's own
  configuration and credential paths, on local and hosted machines alike. Use Auto or a stricter
  mode for local review. Permission checks do not provide filesystem isolation.
- **Autonomy decides what leaves your machine.** Supervised asks before a push, a pull request or a
  merge; Publish before a merge, a close, a release or a workflow; Full asks about none of them
  ([orchestration](AGENTS_AND_FEATURES.md)).
- **The outward gate is a guard, not a sandbox.** It matches the commands it knows. A worker's
  "read-only" brief is an instruction, not a confinement.
- **Ownership.** At Full, an orchestrator merges only a pull request whose head is checked out in
  its worker's worktree; every other case is refused to the agent.

## Subscription credentials

- **Gram never reads your logins.** It reads no Claude Code token, and links Codex's `auth.json`
  by path without reading or copying it. Each CLI keeps and refreshes its own.
- **Isolated per provider and per gateway.** Gateway profiles are opt-in, keep their keys in
  Gram's local vault, and run in homes of their own. A saved key never replaces a subscription
  silently, and a gateway profile's key never leaves this Gram, so such a session doesn't run on
  a joined machine.
- **GitHub Copilot signs in inside Gram's own home**
  ([GitHub Copilot](AGENTS_AND_FEATURES.md#github-copilot)). Gram's pinned Copilot runtime never
  sees your `~/.copilot`, `gh` login, keychain or token variables. A sign-in made in Gram's
  Settings is kept only once you agree to plain text, in `<data>/copilot-owned-home/config.json`
  (owner-only). Only the runtime reads it: Gram never opens it, its own file reads and previews
  refuse it, and it notes the login and host alone (`<data>/copilot-sign-in.json`). Gram deletes
  the file on sign-out, after a sign-in that doesn't finish and when it finds one with no note, and
  never follows a link there; a sign-out that can't delete it names the file. The runtime's cache
  stays in `copilot-owned-home/cache` (`COPILOT_CACHE_HOME`); sign-out also deletes its
  `copilot-user-cache.json`, the one file there that names the account and its plan. Threads'
  session history and the runtime's logs stay, holding neither. GitHub keeps the authorisation until
  you revoke it at [github.com/settings/applications](https://github.com/settings/applications). The one file it writes outside is a
  device id it shares with Microsoft's other developer tools, which Settings names before you sign
  in: `~/Library/Application Support/Microsoft/DeveloperTools/deviceid` on macOS,
  `$XDG_CACHE_HOME/Microsoft/DeveloperTools/deviceid` (else `~/.cache/…`) on Linux, and not yet
  known on Windows. The delete
  is by path, after checking that the home is a real folder and the file a plain file, so a process
  already swapping that folder for a link inside Gram's data folder can have a `config.json`
  elsewhere deleted. Such a process could delete it itself.
- **Copilot doesn't reach your GitHub CLI login.** Its runtime would otherwise run `gh auth token`,
  and `gh` finds its token in the keychain whatever its config folder. Gram puts a `gh` of its own
  first on the runtime's `PATH` that refuses every call, checks before each start that it is
  Gram's, unchanged, runnable by you alone and first, and starts nothing otherwise; Windows has no
  such `gh` yet, so Copilot doesn't run there. The session's commands get the same environment as
  the runtime, with Gram's `gh` first and your token variables withheld: the runtime doesn't load
  your login profile for them, runs a `!command` in bash rather than your shell, and gets no
  `BASH_ENV`, `ENV` or `ZDOTDIR`. **Known limits:** in a Copilot thread, the agent's commands can't
  use `gh` by name, and don't load your login profile. They still run as you: `git` uses your own
  credential helpers (a `git push` pushes as you), unless a helper calls `gh` by name, and a command
  that names your `gh` by its full path uses your login.
- **A token sent to a joined machine is your choice, each time**
  ([a Claude token from this machine](MACHINES.md#a-claude-token-from-this-machine)). It is never
  shown, kept or logged here, is owner-only there, and lasts a year. Deleting it doesn't revoke
  it; revoke it at claude.ai. Its threat model is in the
  design note.

## Helper context consent

Helpers (titles, plans, recaps, suggestions) send your conversation to a model outside the coding
thread, so they need consent of their own
([AI helpers and context consent](AGENTS_AND_FEATURES.md#ai-helpers-and-context-consent)):

- Consent is off by default and separate per provider (Claude, Codex) and per scope (opening
  message, conversation). Gateway consent grants no local permission, and is bound to the exact
  endpoint: editing it voids the consent.
- Claude helpers run with no tools, no MCP, no hooks or plugins and a deny-all permission
  callback. Codex helpers run read-only with no network; residual native tools and ambient CLI
  instructions remain possible, so it is not a full tool-free guarantee.

## Joined machines

[Other machines](MACHINES.md#how-it-is-secured).

- **Guarantees.** A machine joins only with a join code and your confirmation of its key's
  fingerprint. Every dial is signed by its pinned Ed25519 key, within two minutes, with a nonce
  never seen before (kept across restarts). Its endpoints answer only the tailnet name and refuse
  any request with an `Origin`. Removing a machine forgets its key and closes its connection.
- **Does not.** Keep a joined machine from what is placed on it. A machine is trusted with the
  work, repositories and messages of the threads on it, and with those threads' app tools: an
  orchestrator's include starting work elsewhere. Register or join only machines you control
  ([what registering trusts](PROVISIONED_HOSTS.md#what-registering-trusts)).

## Hosted worker machines

A hosted server you sign in to may offer machines for your orchestrators' workers
(design,
[embedding](EMBEDDING.md#workers-own-machines-for-a-desktop-orchestrator)).

- **Guarantees.** Such a machine gets no more than a joined machine, and no subscription token.
  The desktop's calls carry a token narrowed to `machines:workers` and bound to the device key;
  they name no owner, so the server takes the person from the token. The server's answers are
  shown as data, cut to length. A worker runs the model it was given or none.
- **Does not.** Hide the work from the provider: it runs the machine and relays its connection.
  Prove to the provider which orchestrator asks: the provider authenticates the Gram, not a thread
  inside it, so limits it keeps per orchestrator rest on Gram's word.
- **Workers on one machine are not isolated from each other.** When several workers share a
  machine they run as one user, with one home and one process table: each gets its own worktree,
  and can still read what a sibling wrote, including a token a sibling's tool stored. Work that reads what outsiders wrote, or holds a secret of its own, belongs on a machine
  of its own.

## A hosted server's site, opened signed in

Where a hosted server names `site_session_endpoint`, its site's window opens signed in as the app
is ([embedding](EMBEDDING.md#the-servers-site-signed-in-in-the-apps-window)): main asks the server
for a one-time token with the sign-in's `site:session` token, and the window's first request
carries it with a proof of the device key. The window goes only to an address on the server's own
origin. The server's site then holds a session of the same person as the app's sign-in, as a
browser would after they signed in there, so the scope is asked for only of a server that names
the endpoint, and the person grants it there as any other.

Where it also names `workspace_pane_pages`, a workspace opens in a pane of the main window
rather than a window of its own: a view main lays over the main pane, with the window's partition,
preload, rules and one-time sign-in, so one sign-in serves both. The app's own page only says where
the pane is and which workspace it shows; it never sees the view's content, gets no bridge to it,
and the view's calls to the app's bridge are refused as a decision window's are. A page the server
draws sits beside the app's own controls there, so a decision still goes only to a window main
draws. While an overlay of the app's own crosses the pane, the view is hidden.

A server that fronts Gram cells with such a session marks the person's statement as a window's
sign-in ([Docker](DOCKER.md), `crit` `window`). The cell then refuses them what would outlast the
sign-in (shared memory, the orchestrator's charter and standing, project scripts, lasting
approvals), and a cell too old to know the mark refuses the statement outright.

## What waits on you, sent to a hosted server

With the app signed in to a hosted server that names `asks_endpoint`, the person can let one of
their workspaces there take what waits on them in workspaces of this computer they choose
([embedding](EMBEDDING.md#a-desktops-asks-for-a-hosted-server)). Off until they allow it, in a
dialog the app's main process draws; Stop ends it at once.

- **What goes.** For each approval, question and Waiting on you item of the chosen workspaces: what
  kind it is, as one of five fixed labels, under an opaque id this computer made. Never its own id,
  title or text, a tool's or server's name, the thread's title, a draft, a link, a command, a tool's input, choices, a
  plan, or anything of a thread's messages, statuses, usage, digests or reports. Signing in again
  clears what was allowed.
- **How.** Through main, with a token narrowed to `asks:mirror` and bound to the device key. Main
  holds the person's choice and checks every batch against it, field by field, before it leaves;
  the server process can't widen where asks go or what they carry.
- **Does not.** Let the server answer them: they are answered here. Offline, they wait in the
  target's own outbox and go once the server answers; nothing queued for one target goes to another.

## A hosted server's companion

With the app signed in to a hosted server that keeps a companion for the person, the companion here
can show that one ([embedding](EMBEDDING.md#a-hosted-servers-companion)). Off until the person ticks
it at sign-in and picks it in the companion's setup, Customize or tray.

- **What goes.** What the person types to it, and "Gram on" this computer's name. Nothing of this
  computer's threads, files, screen or awareness goes with it, and no agent here is given a way to
  send to it: the calls are refused to every caller but the app's own windows and the companion's.
  An agent that runs as you with no sandbox could still drive those windows, as it could the rest of
  the app.
- **How.** Through main, with a token narrowed to `companion` and bound to the device key, only to
  the addresses on the origin the person signed in to. The page and the server process never hold a
  token.
- **What comes.** Text, drawn as any thread's text is: markdown without scripts. A link opens in the
  person's browser on their press.
- **Does not.** Decide anything there: what waits on the person opens on the server's own page, in
  their browser. A page of the companion turned against it can read that conversation and send
  messages as the person, as it can to a workspace's threads.

## A computer lent to a hosted server

A person can lend folders and apps of their computer to a hosted server's workspace. Commands there
run as them, with no sandbox. The computer's own app keeps the rules; the server is not trusted
with them.

- **Each request is asked on the computer**, by the app's main process, on a card no page can read,
  click or draw. A yes holds for exactly what that card showed.
- **The thread shows it too, as an approval nobody can allow there.** It names the request as the
  server has it, for that person alone, and takes only their no. In that computer's app the page
  keeps an empty place for it and learns no more than the card's height: the app draws the card
  over the place, from its own copy, while the place is whole in sight and still.
- **An app that embeds this may let the person allow requests beforehand**, by the workspace, folder
  and thread it is told of. That choice is the computer's own record, which nothing a server says
  can make, widen or lengthen. Under it nobody is asked.
- **In a folder any thread that works for the person may ask**, a worker's too, whatever began its
  turn. Whose thread it is is the server's word: who started it, or in an orchestrator nobody
  started, who wrote there last. Another person who writes or answers in the turn itself ends it, and a
  worker started in such a turn works for nobody. At most eight commands that nobody was asked
  about run at once for one server.
  Who else wrote in the thread before is shown on the card, not a reason to refuse. An app from
  before this, and the use of apps, go by the points below.
- **A person's message lets its turn ask for ten minutes.** The computer signs a note for it at the
  click, and refuses one that isn't its own, is for another thread or is out of time. A message that
  waited in the thread's queue counts from when its turn took it. How long it waited is the server's
  word, of which the computer counts an hour at most: so a server that was taken over can stretch a
  note from ten minutes to seventy after the time the computer signed, and no further. An edited message needs a new note.
- **What ends that is another person**: one who writes in the turn, answers a card or changes what
  waits on the user, or text whose writer can't be told. A wake, a digest, a worker's report or
  text from outside doesn't by itself, whether it began the turn or joined it. Each carries whose
  words it holds, and another person's in it do. A text kept in a workspace, such as a routine or a
  feature's plan, stays everyone's who wrote something of it until it is removed. The same words
  saved again within 30 days, as by an undo, are theirs too; the server keeps a hash of a removed
  text for that, never the text. So such text can steer what the agent asks for, which the person
  sees on the card.
- **An orchestrator's own words don't end it as its worker reports back.** The orchestrator has them
  already. So another person's words that reached it in an earlier turn, and that it passed on, can
  come back that way. What a person wrote and Gram copied into the
  orchestrator's message counts as that person's. What came to the worker by any other way ends it as usual, and so does all of a
  worker the orchestrator didn't start, took on again, or that ran under a release from before this.
- **Text from GitHub, a chat, an event or a worker's report doesn't hold a request back**, nor what
  the agent reads by itself: files, web pages, command output. Nor does what a colleague wrote to an
  orchestrator hold back its workers. So under a choice from beforehand any of it can steer an agent
  into running a command with nobody asked. An app that offers the choice has to say so first.
- **Does not.** Protect against a hosted server that was taken over while such a choice stands: it
  decides what is sent and what it says of the thread.

## How to judge a finding

Rate who could do it and what they would get:

- **Material.** Something reaches past its party's row in [who is trusted](#who-is-trusted): a page
  or program reaching the loopback server, an agent answering its own approval or consent, a joined
  machine or provider getting a subscription login or work not placed on it, a credential in a log.
- **Known limit.** It stays within a limit stated here: an approved command doing what you
  approved, Bypass acting as you, sibling workers on one machine, a provider seeing what it runs.
  Say which limit covers it.
- **Correctness, not security.** You, or your own Gram and agents, exceeding your own limits, such
  as more workers on your machine than its cap. Fix it when realistic; it isn't a boundary.

Realistic, material findings block a merge. Niche ones go in the pull request as known limits,
one line each. When one class of finding returns round after round, the design has too many
enforcement points: collapse them to one check where the thing happens.

Report a vulnerability privately, as the [security policy](../SECURITY.md) says.
