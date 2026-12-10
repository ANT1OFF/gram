# Security model

[Up: Documentation map](README.md) · [Security policy](../SECURITY.md) · [Architecture](ARCHITECTURE.md#local-trust-boundaries)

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
  button or a cached state never stands in for one ([local trust boundaries](ARCHITECTURE.md#local-trust-boundaries)).
- Decisions (approvals, plan requests, consent) are answered only by you, in the app. Messages
  between threads carry their sender and are never shown as yours.
- No telemetry, analytics or crash reporting. Releases are signed and checked before an install
  takes one ([updates](UPDATES.md)).
- Phone access is opt-in, over a tailnet origin you name ([remote access](REMOTE_ACCESS.md)).

## Approvals and autonomy

- **Permission modes are the CLI's own.** Ask, Accept edits, Plan, Auto and Bypass map to each
  agent's own modes ([permission modes](AGENTS_AND_FEATURES.md#permission-modes-by-harness)). In
  Bypass an agent runs as you: your files, your credentials, your network.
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
  [design note](design/machine-setup-token.md#threat-model).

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
([design](design/desktop-worker-machines.md#6-trust-boundaries),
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
