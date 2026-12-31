# Gram in Docker

[Up: Development](DEVELOPMENT.md)

Gram's server and web app can run in a Linux container. On Windows, or on a Mac where you want the
agents to work on Linux, Docker Desktop then gives you a Linux machine to run them on. You use Gram
from your browser. The image is also the starting point for running Gram in a cluster later.

The image is built from source here. [Packages and images](PACKAGES.md) covers the published
images and the image of the worker host alone.

## Run it

```sh
docker compose -f docker/compose.yaml up --build -d
docker compose -f docker/compose.yaml logs --no-log-prefix gram | grep '^boot ' | tail -1
```

Open the `boot http://127.0.0.1:4317/?boot=…` address the server printed. It signs this browser in.
The address holds the launch token: anyone who has it can use this Gram, so don't paste it into a
chat or a ticket. A restart prints a new one.

Opening it hands the page a second key, in the part of the address after `#`, which no server is
sent. The page keeps it in this browser's storage for Gram's address, and sends it with every
request. Your browser also sends Gram's cookie to other servers on this computer's other ports. The
cookie alone opens nothing but the app's own files, so such a server can't use it. A tab opened in
another browser profile, or after a restart, needs the address again.

The compose file maps the port to this machine's loopback only (`127.0.0.1:4317`), on the same
port the server listens on inside the container, so the printed address works as it is. Other
machines on your network can't reach it.

A stop (`docker compose stop`, or a pod's deletion) sends SIGTERM, which the server takes as the
desktop app's quit: it starts nothing new, gives the agent sessions 4 seconds to stop and save, then
closes the rest and exits 0. It ends itself after 9.5 seconds whatever is left, inside Docker's
default 10, and logs what held it. A turn the stop cut off is marked interrupted at the next start.

## Sign the agents in

The agents run inside the container and keep their logins in its home folder, which is a volume,
so a login lasts across restarts and rebuilds.

```sh
docker compose -f docker/compose.yaml exec gram claude
```

Run `/login` there and follow the link. Then choose **Check again** in Gram. Codex is in the image
only when it was built with `--build-arg CODEX_VERSION=<version>`. Its browser login returns to a
port inside the container, so use its device code instead:
`docker compose -f docker/compose.yaml exec gram codex login --device-auth`.

The GitHub CLI is in the image (`--build-arg GH_VERSION=` leaves it out); **Clone from GitHub**,
pull requests and their checks need it. Sign in with
`docker compose -f docker/compose.yaml exec gram gh auth login` and choose the one-time code.

## Your code

Clone repositories inside the container, from **Clone from GitHub** in Gram or with `git clone` in
`docker compose -f docker/compose.yaml exec gram bash`. They live in the `gram-home` volume with
everything else Gram keeps. A folder bind-mounted from Windows works too, but git and file watching
are much slower across that boundary.

## What it changes

- The image sets `GRAM_CONTAINER=1` and `GRAM_LISTEN_HOST=0.0.0.0`, so the server listens on the
  container's own network, which only the port mapping reaches. Without `GRAM_CONTAINER=1` the
  server ignores `GRAM_LISTEN_HOST` and listens on loopback, and the desktop app drops both. Every
  request still needs a loopback `Host`, the launch cookie and the page's key.
- To use another port, change the mapping's two sides and `GRAM_PORT` together. A `Host` that
  doesn't match the server's port is refused.
- The image holds no source checkout. `/opt/gram` is the server built to run on its own: one file,
  `server.mjs`, with what it starts beside it and the web app in `web`
  ([how](PACKAGES.md#images)). Its code is already compiled, in `/opt/gram-compile-cache`, which
  the image's own command loads, so a container starts sooner. A command of your own keeps that
  with `node --import /opt/gram/use-compile-cache.mjs /opt/gram/server.mjs`.
- Phone access, the desktop app's tray and native notifications aren't part of the container.
- Sign-ins that return to `localhost`, such as connectors' and Codex's browser login, can't reach
  the container. Previews of an agent's dev server run on the container's loopback and don't open
  from your browser yet, but agents can browse them ([below](#the-agent-browser)).

| Build argument        | Default                       | What it sets                                        |
| --------------------- | ----------------------------- | --------------------------------------------------- |
| `CLAUDE_CODE_VERSION` | the version in the Dockerfile | Claude Code from npm                                |
| `CODEX_VERSION`       | unset                         | Codex from npm, when set                            |
| `GH_VERSION`          | `2.108.0`                     | The GitHub CLI's release; empty leaves it out       |
| `CHROMIUM`            | `1`                           | Chromium for the agent browser; empty leaves it out |
| `NODE_IMAGE`          | `node:26.15.1-trixie-slim`    | The image it runs on                                |
| `BUILD_IMAGE`         | `node:26.15.1-trixie`         | The image it builds in                              |

## The agent browser

Agents' `browser_*` tools work in the container that `compose.yaml` starts: the image has Debian's
Chromium, and the compose file switches the server's headless browser on for them
([how](AGENTS_AND_FEATURES.md#the-agent-browser-without-the-desktop-app)). The image alone leaves
it off: a container started from it without `GRAM_HEADLESS_BROWSER` has no browser, and the tools
say so.
It reaches the container's loopback only, so an agent can open and test the dev server it started
there, and nothing on the internet or your network. The thread's Preview tab shows its page live
in your browser, and a click or a key in it takes the page over until you hand it back.

Chromium runs without its own sandbox here (`GRAM_BROWSER_SANDBOX=0` in `compose.yaml`), since the
container's user can't make the namespaces it needs. The container is the boundary, as it is for
the agents, which run as the same user. That holds only for threads in this container, so a
browser without its sandbox opens no page for a thread whose session runs on another machine, a
[headless control plane](#a-headless-control-plane)'s threads among them: the tools say why. An
operator who accepts that risk sets `GRAM_BROWSER_UNSANDBOXED_ELSEWHERE=1`; otherwise run the
browser with its sandbox, or leave it off. Build with `--build-arg CHROMIUM=` to leave Chromium
out; the tools then say the server's browser couldn't open a page.

## Hosted features

The features for running Gram as a service behind another one are off unless **Hosted features**
is turned on, at the head of Settings → Machines → Hosted servers (`hosting.enabled`). A server with no window takes the same setting
from its environment when it starts: `GRAM_EMBEDDING=1` turns it on, `GRAM_EMBEDDING=0` turns it
off, and without the variable the stored setting stays as it is. Only the app on the server's own
machine changes it; a paired phone can't.

What a deployment configures once it is on is in [running Gram behind another service](EMBEDDING.md).

### Move a workspace to another Gram

With hosted features on at both ends, a workspace can leave one Gram and carry on in another, for
example from the app on your computer to a server with no window. Both calls are for the app on
the server's own machine, with its launch cookie; a paired phone or a joined machine is refused.

1. On the Gram it leaves, `POST /workspaces/export` with `{"workspaceId": "…"}` answers the
   workspace as one JSON bundle. It is refused while the orchestrator is mid-turn, and it
   pauses the workspace there so two orchestrators never work the same branches. Send
   `"pause": false` to take a copy and keep it running.
2. On the Gram it moves to, `POST /workspaces/import` with
   `{"bundle": …, "projects": {"<project id in the bundle>": {"root": "/path/on/this/server"}}}`.
   Every repository of the workspace needs its folder here named; nothing is cloned or guessed.

What moves: the charter, stages and groups, the orchestrator's conversation and its memory, the
feature cards, the audit that budgets are counted from, and the transcript of every worker. The
orchestrator opens under the same thread on a new session, on a model this server chooses, and its
first digest tells it what moved and where its repositories are now.

What stays: agent sessions, worktrees and anything not pushed from them, folder grants, approvals
in flight, file checkpoints, attachments, routines' state and sign-ins. Workers that were open
arrive as finished ones: their branch, pull requests and last report are told to the orchestrator,
which starts workers again where it needs them. Push the branches before you export.

An import replaces nothing. It is refused when the workspace or its orchestrator's thread is
already there, when the bundle came from a newer Gram, or when a repository has no usable folder.
The app's settings in the bundle (review bots and workspace defaults) are taken only with
`"adoptSettings": true`. A bundle is scrubbed of what looks like a credential, but it holds your
conversation and memory: keep it as you would those. Import only a bundle you exported or trust: it
brings its own charter, with its autonomy, and its orchestrator starts working. Its routines arrive
switched off, for you to turn on here.

### Sign-in through a proxy

With hosted features on, a server can leave sign-in to a proxy you run in front of it: an
identity-aware proxy or a gateway of your own. The proxy signs people in however it likes, then
tells Gram who each request is from in a statement it signs. The launch token no longer signs
anyone in, and isn't printed.

Set all four of these where the server runs. With some of them missing or malformed the server
refuses to start.

| Variable                 | What it sets                                                                      |
| ------------------------ | --------------------------------------------------------------------------------- |
| `GRAM_IDENTITY_KEYS`     | The proxy's Ed25519 public keys, as a JWK Set (`{"keys":[…]}`), each with a `kid` |
| `GRAM_IDENTITY_ISSUER`   | The `iss` the proxy's statements carry                                            |
| `GRAM_IDENTITY_AUDIENCE` | The `aud` that names this one server; a statement for another is refused          |
| `GRAM_PUBLIC_ORIGIN`     | The one `https://` origin browsers use; a request from another origin is refused  |

On every request, WebSocket upgrades included, the proxy sets the `x-gram-identity` header to a
JWT signed with one of those keys (`alg` `EdDSA`), and removes any `x-gram-identity` the client
sent. The claims:

- `iss` and `aud`, as configured.
- `sub`, an id for the person that never changes, and optionally `name` to show.
- `role`: `member`, who works in threads, workspaces, pull requests and pages, or `viewer`, who
  can read threads, diffs, docs, memory and settings, and change nothing but their own view
  (below). A viewer can read any file in a thread's folders, including ones that hold secrets,
  such as `.env`. Neither changes the server's own setup: its settings beyond a person's own
  view, gateway profiles and keys, connectors, agent CLI installs, `keybindings.json` and palettes. Nor
  do they read the agent sessions in its own accounts, its diagnostics or its logs. The deployment
  supplies those ([settings supplied from outside](EMBEDDING.md#settings-supplied-from-outside)).
  On a headless server no member browses its disk, adds or clones a project onto it, or lists
  it other than by a thread's folder.
- `iat` and `exp`, at most five minutes apart. Make a new statement per request.

A person who signed in through a window's sign-in, one another app lent a window of its own and
which ends with that app's sign-in, is marked in the header: `"window": true`, named in `crit`
(`"crit": ["window"]`, and nothing else there). A server that doesn't know the mark refuses the
statement for its `crit`, so such a person is never let in to one that would let them do more.
Here they work as their role allows apart from what would outlast that sign-in: shared memory and
what dreams adopt into it, the orchestrator's charter, resuming orchestration or a feature,
unparking a thread, letting a held brief go, a project's scripts, a change to a workspace that
exists (its name, projects, home, charter or environment), the orchestrator's model of one
(`orchestrator.switch`, a handoff or a task that names it), permission rules kept for every later
session (`permissionRules` on a close or a worktree's removal), removing a workspace, approving a card that sets up what lasts (a routine, a
workspace's or project's settings) and approving a tool for every later session. Each is refused
with a message that says to use a browser; pausing, stopping and declining stay theirs.

Each person keeps their own view. The pane grid and which pane has the focus are saved under the
person's `sub`, beside the settings everyone shares: a person reads the shared settings with their
own laid over them, a change to their own is written for them alone, and only their own
connections are told of it. So two people in one server each come back to their own panes, and
one changing focus moves nobody else. A viewer may save their own view; it is the one thing a
viewer changes, and it is not put on the record of changes. Every other setting is shared, and a
[supplied setting](EMBEDDING.md#settings-supplied-from-outside) still wins over both.

What sits in front can also speak for itself. A statement whose header has `typ`
`gram-service+jwt`, with `role` `service` and a `path` claim, names no person: it is the
platform's own, for the calls only it makes. It reaches `POST /machines/provision`,
`/machines/remove` and `/machines/list`, to register and remove the hosts it starts,
`POST /machines/stop/status`, `/prepare`, `/cancel` and `/resume`, to stop and resume them, and
`POST /workspaces/export` and `/workspaces/import`, to move a workspace in or out. It reaches
nothing else, and a member or a viewer reaches none of those.

- `path` is the one path the statement is for, such as `/machines/provision`. Sign one per call.
- Send `Origin` set to the public origin, as the app's own requests carry.
- It removes only hosts registered this way, never a machine someone joined.
- Never sign one for someone who signed in: whoever holds one can add a machine that threads
  then run on. The `typ` header is what marks it, so a role copied from your directory can't.
- Its calls are recorded like a member's, under its `sub`, with how each was answered. The ones
  that only read (`/machines/list`, `/machines/stop/status`, `/machines/jobs/get`) are recorded
  only when they are refused or fail, so a platform can poll them.

A statement whose header has `typ` `gram-device+jwt` is for a person's lent device, and for one
path only: `/device/connect`, where the front forwards a device's dial once it has checked the
device is registered to that person. It carries `device_key`, `workspace` and `path` beside the
person's claims, and no other statement reaches that path. See
the control plane's dial.

The server holds public keys only, so it can't sign a statement itself. What you have to keep
true around it:

- The proxy is the only thing that can reach the server's port. A statement is good for a few
  minutes for whoever holds it, so the hop from the proxy to the server stays private.
- A WebSocket is checked when it opens and keeps its person and role until it closes. When
  someone signs out or their role changes, the proxy closes their connections.
- A WebSocket the proxy leaves open is closed by the server after 15 minutes, and the app
  connects again with a new statement.
- The proxy doesn't route `/mcp` or `/host/*`. Those are the agents' and joined machines' own
  routes, with each thread's token or a machine's own proof, and are unchanged. A request there
  that carries a statement is refused. Phone access and the Machines page are off behind a proxy.
- With the four variables set but hosted features off, the server logs a warning and takes the
  launch token as usual.

Each change a member makes is recorded with who made it: the call, the thread or workspace, and
what identifies the thing changed (a message's id, a request and its allow or deny, the names of
the settings), never what was typed. A call that failed is recorded as failed. Keystrokes in a
terminal aren't recorded; opening one is. The `actor_events` table in the database holds a year
of them. A message, an answer and a settings change by two people are two people's entries.

### Decision hook

With hosted features on and `GRAM_DECISION_HOOK_URL` set (an `http` or `https` URL with no
credentials in it; `GRAM_DECISION_HOOK_TOKEN` is sent as a bearer token, or the contents of the file `GRAM_DECISION_HOOK_TOKEN_FILE` names, read again for every call, for a token that is replaced while the server runs), the server asks that
endpoint before an outward action and does what it answers: `allow`, `refuse`, or `ask` a person.
The [wire shapes](../packages/contracts/src/embedding.ts) are version 1.

| Asked about                                                       | Where                                                                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A push, and opening, merging or closing a pull request, a release | An agent's own shell command, read as the [outward gate](../packages/agents/src/outward.ts) reads it; the app's Push and pull request buttons |
| A connector's call                                                | A Claude agent's call to any MCP server but Gram's own                                                                                        |
| A spawn, and arming a merge                                       | The orchestrator's `spawn_worker` and `merge_when_ready`, and a thread's `set_auto_merge`                                                     |
| A reply in a host's conversation (`conversation.reply`)           | The `reply` tool, with the conversation, the text and each file's name, type, size and SHA-256, before anything is sent                       |

- `allow` on an agent's command answers it with no card. On one of Gram's own tools it leaves the
  call to the approval Gram would have asked for anyway.
- `refuse` stops the action. The agent is told why in the call's result, and the thread shows the
  same line as a notice.
- `ask` raises the usual approval card, with the endpoint's reason on it, and its `ask.opened`
  names the call that asked (`decisionId`), an action the server takes itself included. When a
  person answers it the endpoint is asked again, naming the first call and the card, and the action
  runs only if a person approved it and that answer is `allow`. For an action the server takes
  itself, an `ask` on that second call (the endpoint doesn't take this person's answer) raises a
  new card in its place, at most five for one action, so an answer from someone the endpoint
  doesn't name neither lets the action through nor ends it; a rejection is asked about too, and
  the endpoint can only ask again or let it stop there.
- A shell command's `detail` has `command`, `force` for a push that rewrites, and `settings` where
  the call has more than the command, such as its folder or running outside the sandbox: a SHA-256
  of those, so an endpoint can tell the same command run another way. A connector's own prompt has `asks`, a
  SHA-256 of its words.
- A spawn's `detail` has its `title`, `project`, `feature` and the start of its `brief` (2,000
  characters), and where the orchestrator gave them the `paths` it will touch, the `issue` it is
  for, `alsoIn`, `model`, `machine` and `branch`.
- With sign-in through a fronting proxy on, a request for something a person did in the app
  carries that person's id as `actor.id`, and the second call for an approved card names who
  approved it in `approval.answeredBy`.
- No answer within ten seconds, any status but 200, or an answer that doesn't read as one is a
  refusal. Redirects aren't followed, and an answer over 64 KiB isn't read.
- A `GRAM_DECISION_HOOK_URL` that is set but isn't a whole `http(s)` URL (or has credentials or a
  fragment in it), or a token with spaces or control characters, refuses every one of these
  actions and says so in the log at start. It does not turn the hook off.

While it is on, every thread's sessions open with the outward gate at its strictest and their
connector calls gated, whatever the workspace's autonomy says, so that each of those calls reaches
the endpoint; turning it on or off takes effect in sessions opened afterwards. Like the outward
gate, it reads command spellings: it is not a boundary against an agent that pushes by a route
Gram can't see, which is for whatever holds the credentials to enforce. Not asked yet: a Codex
agent's connector calls and the merge an armed `merge_when_ready` makes
later (it is asked when the merge is armed). A session that was already open when the hook came
on keeps the gates it opened with until it is next opened.

With hosted features on and both `GRAM_SCHEDULER_URL` and `GRAM_DECISION_HOOK_URL` set, automatic routines
on owned machines also ask the hook for permission to start. Support the
[`routineStart` question](EMBEDDING.md#routines) before updating the server. Only a
200 response containing exactly `{ "mayRun": true }` permits a start. Without a
hook or an owner, automatic routines run as before.

### Stored state elsewhere

With `GRAM_STORE_URL` set (`GRAM_STORE_TOKEN` as its bearer token, or `GRAM_STORE_TOKEN_FILE`), the
server's state is held by that service and the database in the data directory is a throwaway copy:

- At start the server takes the state for itself (`POST /lease`), reads it (`POST /load`, a page at a
  time) and makes `gram-v1.scratch.db` of it. The service may leave out all but
  the newest of `actor_events`, and then clears the old ones itself. Only one server holds a state
  at a time. What an upgrade then changes is kept as one write before anything else is.
- The messages of a thread are read when something first needs them. The server asks for the rest
  with `"apart": true`, and the last page lists the threads that have messages:
  `"threads": [{"id", "messages", "closed", "live", "open"}]`. `POST /load` with `"threads": ["id"]` then
  answers the messages of those threads. Threads with a message still open are read at the start, and
  everything is when an upgrade is to run. A store that answers `400` to `apart` is asked for
  everything. The first search across all threads reads the rest of them, which can take a while.
- Every transaction is sent as the rows it changed (`POST /write`), under the next number, and is
  committed here only once the service has it. A write whose answer was lost is sent again under
  its number.
- When a write that something waits for can't be kept within five minutes, or another server has taken
  the state, nothing is committed and the server stops. Started again, it reads the state anew.
- Renewals of the lease, and rows nothing waits for, carry the header `x-gram-can-wait: 1`. A store
  whose database sleeps may turn those away without waking it. They are tried again every ten
  seconds and stop nothing by failing.
- The small state files in the data directory are kept with the state, and written back before
  anything reads them. Larger files go to the object store ([EMBEDDING.md](EMBEDDING.md)), and
  secrets are not sent. An address or token that can't be used stops
  the start.

[kept-client.ts](../packages/server/src/persistence/kept-client.ts) is the client. Unset, the database
in the data directory is the only copy, as before.

### Event sink

With hosted features on and `GRAM_EVENT_SINK_URL` set (`GRAM_EVENT_SINK_TOKEN` as its bearer
token, or `GRAM_EVENT_SINK_TOKEN_FILE` as for the hook), the server sends what happens to that endpoint in order: threads as they are made, change
and go, each thread's status, approval cards and questions as they open and close, feature cards,
each turn's usage, and every decision the hook made.

- Events are numbered from 1 with no gaps and kept in `event-sink.db` in the data folder until
  the receiver confirms them. Each POST carries the next few; the answer `{"ack": n}` says the
  highest number the receiver holds, and the next POST starts at `n + 1`, forward or back.
- Delivery is at least once: a receiver ignores a number it already holds. After a restart the
  server goes on from the last confirmed number, so nothing recorded is skipped.
- A POST carries `x-gram-can-wait: 1` when all that is unsent happened with nobody at work: a
  person's computer that came or went (`device.connected`, `device.disconnected`) or a feature's
  card that moved. A front that holds calls for a sleeping receiver may drop such a POST instead of
  waking it. The events go again within half a minute, and at once with the next event of any
  other kind, in the same order.
- Each start opens with `sink.started`, which lists every open thread, for a receiver to put
  right what a crash kept from being recorded.
  It also lists the cards open now (`openAsks`): any other card a receiver holds open was
  withdrawn. A restart keeps the items of Waiting on you, and the cards an answer still means
  something to after it (see [What a card asks](EMBEDDING.md#what-a-card-asks)).
- Each item of Waiting on you is an ask too, `wt:<threadId>:<itemId>`: see
  [Waiting on you as asks](EMBEDDING.md#waiting-on-you-as-asks).
- With `GRAM_ASKS_NOTIFY_PEOPLE=1` the receiver says it tells the people an ask waits on of it
  itself: an orchestrator's `notify_user` that it needs the user, sent while a card of a thread in
  its workspace is open, is dropped, and the orchestrator is told why. Unset, every notification
  goes as before.
- With sign-in through a fronting proxy, a thread's events say who started it (`createdBy`).
  Each usage reading names its turn (`turnId`); readings are running totals for that turn.
- `thread.upsert` and `sink.started` carry what a thread runs on: `model`, `agent`, `mode` (its
  permission mode) and `effort`, absent when none is chosen. A server from before `mode` was sent
  leaves both out, which says nothing of either.
- `thread.queue` `{id, queued}` says how many messages wait for a thread's next turn. It is sent
  only when the number changes, so a turn that nothing waits behind sends none; `sink.started`
  carries `queued` for every thread.
- `thread.background` `{id, running}` says how many tasks a thread's agent has running in the
  background, a shell or a subagent, and is sent only when the number changes. They outlive the
  turn that started them, and the agent takes a turn of its own to report on one that ended.
- `featureCard.upsert` lists the feature's `workers` by id, and in `pulls` each one's pull requests
  by the same id: `{repo, number, url?, state?, checks?}`, `state` `open`, `merged` or `closed` and
  `checks` `passing`, `failing`, `pending` or `none`, each absent while it isn't known.
- `workspace.described` says how a workspace works, as `workspace-controls` answers it: its
  `description`, and in `readableBy` and `readers` who may read it, where that isn't everyone. It
  comes at the server's start and about a second after a change, counts as nobody at work, and names
  in `workspaces` every workspace there is, so a receiver can drop the others. A description holds
  at most 256 KB: what was cut is counted in `leftOut`. It is sent only while the receiver's answers
  carry `"takes": ["workspace.described"]`, so one that doesn't know it never logs a description.
  Every start sends `sink.started`, so the first answer comes at once.
- An answer in a thread's side chat is no turn of the thread: once it ends, its use is sent on the
  thread as `sideChat.usage` `{id, startedAt, model?, inputTokens, outputTokens, cacheReadTokens?,
  cacheWriteTokens?, costUsd?}`, the cost of that answer alone.
- The last 10,000 confirmed events are kept in case the receiver falls back. If it asks for older
  ones, or the file is lost, a new `source` id starts again at 1. An `ack` above the last number
  in the POST it answers is not believed, and the same events are sent again.
- If the receiver takes nothing while 200,000 events wait, the backlog is given up and a new
  `source` id starts at 1 with `sink.started`.
- With `GRAM_EVENT_SINK_MESSAGES=1` the sink is sent each thread's messages too, as `message`
  events. Unset, it sends none, and nothing else about the sink changes. A message is sent once
  when it settles (a person's message as it is stored, a reply when it has finished streaming or
  its turn ends) and again each time the stored message changes afterwards, never while it
  streams. `data` holds its `id`, its stored revision `rev` (a receiver keeps the highest it has
  seen), `role`, `turnId` where it belongs to a turn, `at` (when it was written, epoch ms), `seq`
  (its place in its thread) and `message`, the stored message as the server gives it to its own
  web app. With sign-in through a fronting proxy, a message a person sent names them as the
  event's `actor`. One event is at most 256 KB: a larger message keeps its text and has its
  largest tool results cut first, each cut marked `{"truncated": true, "bytes": n}`, and
  `truncated` is then true; the whole message stays in the server's own store. A receiver that
  takes more says so with `GRAM_EVENT_SINK_MESSAGE_MAX_BYTES`, the most one event may then be:
  what is stored in more is still cut, and the open threads' messages that were cut to a smaller
  size before are sent once more. A server whose state is [elsewhere](#stored-state-elsewhere) says
  `kept`: the store has the message whole, so an event stays within 256 KB and says `kept: true`. A fork's copied
  messages and a reopened thread's history are sent when they are put there. A thread's
  `thread.removed` takes its messages with it: a receiver deletes them then. A rewind takes
  messages out of a thread for good: `messages.removed` names them in `ids` (at most 500; more are
  told in several events), after everything said of them before, and a receiver deletes those.
- With `GRAM_EVENT_SINK_LIVE_URL`, beside the sink and with its token, running turns' text goes there
  while somebody reads it (`LivePush` in `packages/contracts/src/embedding.ts`). The answer names the
  threads that are followed: only those are sent, four times a second, and only what changed. A word
  or a private key still being written is held back. Nothing of it is stored or sent again later.
- Messages stored before the setting was on are sent too, once: the first time the sink runs with
  it on, each open thread's stored messages go as the same `message` events, the oldest thread
  first and each thread's in order. They go a page at a time (up to 50 messages or 1 MB), at
  most one page every half second, and a page is recorded only once the receiver has confirmed
  everything before it. So what happens meanwhile waits behind one page at most, and a receiver
  that is down is owed no more until it is back. Which threads are left, and how far the current
  one has got, is kept in `event-sink.db`: a restart goes on from there and sends nothing
  confirmed again. A message that settles or changes meanwhile is sent as it does, so a receiver
  may get one of these twice with the same `rev`. Closed threads' messages are not sent. With the
  setting off, or once it is done, nothing of this runs. Hosted features turned off stop it, like
  the rest of the sink, and messages stored while they or the setting were off after it was done
  are not sent.
- A new `source` id does not send every message again by itself, since the receiver still holds
  the messages it confirmed. After a backlog is given up, each thread that had messages in it is
  sent again from the first of those. After the receiver asked for events older than the ones
  kept, it has said it lost events it had confirmed, any of which may have been a message, so
  every open thread's stored messages are sent again, the same way. A lost `event-sink.db` is a
  first run.
- A card's closing says how: `answered`, with the person's `approve` or `reject` and (with
  sign-in through a fronting proxy) who they are, or `withdrawn` when it went unanswered.
- With sign-in through a fronting proxy, a card is answered as its own request,
  `POST /asks/answer` with `{"threadId", "requestId", "answer"}`, which the app sends; the socket
  refuses answers. The closing then carries `proof`: the proxy's statement for that request, its
  method and path, and its body, exactly as received, for a receiver to check who answered
  without taking the server's word for it.
- A thread's reply in one of the platform's conversations is sent as `conversation.reply`, and a conversation changing hands as `conversation.owner` ([Conversations](EMBEDDING.md#conversations)).
- Nothing is recorded while hosted features are off. Transcript messages aren't sent yet.

## A headless control plane

With `GRAM_HEADLESS=1` the server runs no work itself. It starts no agent, opens no terminal and
makes no worktree in the container; every thread, an orchestrator's included, runs on a
[joined machine](MACHINES.md). It is one of the hosted features, so the server only starts with
`GRAM_EMBEDDING=1` set as well (or the setting already stored on), and says so when it isn't.

```yaml
services:
  gram:
    environment:
      GRAM_EMBEDDING: "1"
      GRAM_HEADLESS: "1"
```

- A deployment whose GitHub route can't merge sets `GRAM_MERGE_UNAVAILABLE` to why. Agents are
  then not offered merging, and `merge_when_ready` and `set_auto_merge` refuse up front with that
  reason, so a ready pull request is left for a person.
- A machine gets in as any does: joined over Tailscale, or, with no tailnet around the
  container, registered by its key as a [provisioned host](PROVISIONED_HOSTS.md).
- A thread whose request names no machine goes on the confirmed machine online now that joined
  first. A worker's `machine` and the composer's Machine select still pick another.
- An orchestrator works in the machine's own clone of its project, on the clone's default branch.
  Workers get worktrees of that clone, as they do on any joined machine.
- With no machine joined, or none online, starting a thread is refused with the reason. Opening a
  terminal here, or a thread in a worktree of this machine, is always refused.
- A thread started from a [profile](THREAD_PROFILES.md#on-a-headless-control-plane) goes on the
  same machine, in a folder its host makes for it.
- The models offered are the first list of: the person's own machine's Claude Code, where the
  deployment started one for them ([Hosts on demand](EMBEDDING.md#hosts-on-demand)); the list that
  machine last reported, while it is stopped or has not reported yet (kept until this server
  restarts); the default machine's. A step with no list falls through to the next. A new thread
  still goes where placement puts it: the person's own machine while it is online. Where hosts are
  started on demand, a signed-in person with none of theirs online is asked to start one rather
  than placed elsewhere, and is offered no other machine's models; otherwise it goes on the
  default machine, which is never one started for a person or for the threads placed on it. The launch checks for
  local tools don't run, and their answer says so (`headless: true`, and no tool listed), so the web app shows no setup
  banner or title-bar chip for tools this container was never asked to have. Each machine's own
  tools and sign-in show in the Machine select and Settings → Machines.
- A memory update runs its Claude Code session on the workspace's orchestrator's machine, with
  its files kept here ([how](EMBEDDING.md#memory-updates-on-a-headless-server)). A Codex one
  isn't available headless.
- Not on a machine yet, so not available headless: Codex sessions, sessions through a gateway
  profile, and handing an orchestrator over to a new session.
- The server still keeps a folder for each project (added or cloned in the container), which it
  reads the project's remote and branches from. Nothing is run in it.
