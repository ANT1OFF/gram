# Running Gram behind another service

[Up: Docker](DOCKER.md#hosted-features)

A Gram server can run as one part of a larger deployment: self-hosted for a team, or inside a
platform that brings its own sign-in, scheduling and storage. This page covers the seams such a
deployment configures. Every one of them is inert until **Hosted features** is on
([Docker](DOCKER.md#hosted-features)); with it off the server behaves as the desktop app's own,
whatever its environment says.

The seams are configured from the server's environment, never from settings, and a malformed
value stops the server at start rather than half-configuring it.

| Variable                   | What it sets                                                                      |
| -------------------------- | --------------------------------------------------------------------------------- |
| `GRAM_EMBED_TOKEN`         | The bearer token the platform's services send on `/embed/v1/*`                    |
| `GRAM_REPO_EVENTS`         | `pushed`: repository events arrive on `/embed/v1/repo-events`; needs the token    |
| `GRAM_SCHEDULER_URL`       | Where wakes, snoozes and routine runs are registered; needs the token             |
| `GRAM_SCHEDULER_TOKEN`     | The bearer token sent to the scheduler (or `GRAM_SCHEDULER_TOKEN_FILE`)           |
| `GRAM_OBJECT_STORE_URL`    | Where attachments, docs and outputs are kept as well as on the disk               |
| `GRAM_OBJECT_STORE_TOKEN`  | The bearer token sent to the object store (or `GRAM_OBJECT_STORE_TOKEN_FILE`)     |
| `GRAM_MEMORY_STORE_URL`    | Where orchestrators' memory is kept, in place of the disk                         |
| `GRAM_MEMORY_STORE_TOKEN`  | The bearer token sent to the memory store (or `GRAM_MEMORY_STORE_TOKEN_FILE`)     |
| `GRAM_HOST_PROVIDER_URL`   | Where a person's machine is asked for, on a headless server; needs the token      |
| `GRAM_HOST_PROVIDER_TOKEN` | The bearer token sent to the host provider (or `GRAM_HOST_PROVIDER_TOKEN_FILE`)   |
| `GRAM_GITHUB_ROUTE_URL`    | Where a headless server's `gh` reaches GitHub ([A GitHub route](#a-github-route)) |
| `GRAM_GITHUB_ROUTE_TOKEN`  | The bearer token sent to the GitHub route (or `GRAM_GITHUB_ROUTE_TOKEN_FILE`)     |
| `GRAM_CONTINUE_CUT_TURNS`  | `1`: turns a restart cut off go on at the next start ([below](#cut-off-turns))    |
| `GRAM_SECRET_PATHS`        | More places holding the deployment's secrets, which no file preview reads         |

Tokens are at least 32 characters with no whitespace. A `*_TOKEN_FILE` is an absolute path in
place of its token, never beside it, and is read again for every call, so a deployment can hand
the server short-lived workload tokens that it rotates on disk. The server takes them out of its own
environment once it has read them, so no agent, terminal or `git` process it starts inherits one.
A file a `*_TOKEN_FILE`, `*_SECRET_FILE` or provisioned TLS setting names, and the folder holding
it, are never read by a file preview or a file link, whatever a thread's messages say; so is every
path in `GRAM_SECRET_PATHS` (absolute, separated by the platform's path delimiter). On a server
people sign in to, a preview reads only inside a thread's own folders.

## Cut-off turns

When the server crashes, or is away longer than the machines keep its sessions, the turns that were
running are cut off, and each thread waits for its next message. On a deployment whose threads run
with nobody watching, that message never comes. With `GRAM_CONTINUE_CUT_TURNS=1` the next start asks
each of those threads to go on, in the same conversation on the same machine.

- **Nothing outward twice.** The thread is told that a call the restart cut off may have gone
  through, to look before it repeats anything that reaches outside its folder, and to leave a step
  it can't check and say so in its answer. This is an instruction to the agent, not a block on its
  calls. Where the server's own record covers the turn, the note lists what it saw
  ([workers after a restart](AGENTS_AND_FEATURES.md#workers-after-a-restart)).
- **One agent at a time.** A machine ends what is left of the old session before it opens the one
  that goes on.
- **Asked again.** A turn that waited on an approval, a question or a plan goes on as well, and is
  told to ask again: a restart drops the card.
- **Left for its people:** a thread whose turn a person had stopped; one that is archived, done, or
  waiting for a usage limit, a machine or a session switch; one with a message queued, which opens
  it anyway; an orchestrator in a paused workspace or in the middle of a handoff; a worker whose
  workspace is paused or whose orchestrator is gone; and one carried on 3 times in the last hour
  already, however it was cut.
- **Workers** go on too, unless **Resume workers on restart** was set, which then decides. Until
  it is set, the settings page shows it off, though the deployment's choice is on. A worker that
  waited on a card is left, as that setting always did.
- **A machine gone for good.** A thread moved to a new one with `lost: true`
  ([moving a thread](THREAD_PROFILES.md#moving-a-thread-to-another-machine)) carries on the turn the
  old one took with it the same way: in a new session given the recent turns, told that its files
  there are gone. A machine lost over an hour ago leaves its turn to the thread's people, and so does
  `continueTurn: false`, for work the platform has given up on.

The [event sink](DOCKER.md#event-sink) is told of every turn a restart or a lost machine cut off,
before anything carries it on: `turn.cut` `{id, turnId, startedAt}`. A platform that sits between
the agents and other services can use it to hold back a call the thread had already made in that
turn. So nothing is carried on until the receiver has confirmed the event: a restart waits a minute
for it, a move 20 seconds. Unconfirmed by then, the turns are left for their people.

Unset, only that setting has anything continued. Either way the
[event sink](DOCKER.md#event-sink) is told of each cut turn that nothing carries on: a
`thread.status` of `error` whose `detail` says the restart cut it off, so a receiver doesn't show
the thread at work for good.

## Calls into the server

The platform's own services call the server under `/embed/v1/`. These paths exist only while
Hosted features is on and `GRAM_EMBED_TOKEN` is set; otherwise a request to one is answered as a
request to any path the server doesn't have.

A caller proves itself with `Authorization: Bearer <GRAM_EMBED_TOKEN>` and nothing else. No cookie
stands in for the token, a request carrying an `Origin` header is refused whatever its token, and
the token opens no other path. These calls are let past the loopback `Host` check, since a service
reaches the server by its address inside the deployment: keep the server's port off any network a
browser or an untrusted workload can reach. Bodies are JSON objects of at most 256 KB.

With [sign-in through a proxy](DOCKER.md#sign-in-through-a-proxy) on, these calls still take the
token alone and need no signed statement. A request that carries a statement is a person's, and a
person has no path under `/embed/v1/`: the proxy doesn't route them.

| Status | Meaning                                                  |
| ------ | -------------------------------------------------------- |
| `200`  | Done; the body says what was done                        |
| `400`  | The body isn't what the path takes; `error` says what is |
| `401`  | No bearer token, or not the configured one               |
| `403`  | The request carried an `Origin`                          |
| `404`  | No such path under `/embed/v1/`                          |
| `405`  | The path doesn't take that method                        |
| `413`  | The body is over 256 KB                                  |

## Pushed repository events

By default the server asks GitHub about each open thread's pull request on a timer. With
`GRAM_REPO_EVENTS=pushed` it stops: whoever receives the repository's webhooks tells the server
what changed, and the server reads that pull request then.

```http
POST /embed/v1/repo-events
Authorization: Bearer <GRAM_EMBED_TOKEN>
Content-Type: application/json

{ "events": [ { "repo": "acme/web", "number": 12, "branch": "feat/x", "kind": "check" } ] }
```

- `repo` is `owner/name`. `number` is the pull request and `branch` its head branch; both are
  optional. Send `branch` for a pull request that was just opened, which its checkout knows only by
  its branch. An event naming neither is about every checkout of the repository.
- `kind` is one of `pull_request`, `check`, `review` and `comment`. It is optional and changes
  nothing: the read shows whatever changed.
- A call carries 1 to 200 events and answers `{ "accepted": <events>, "checkouts": <read> }`.

An event carries no state. It names what changed and the server reads it from GitHub as it reads
everything else, so a stale or mistaken event costs one read and shows nothing untrue. Events for
one checkout within a second are one read, reads of one checkout are at least five seconds apart,
and no read is made while GitHub is rate limiting the server. Without `GRAM_REPO_EVENTS=pushed`
the path answers `409`. An event touches a checkout when it names the pull
request the checkout shows, its branch, or a pull request one of its threads is bound to, follows
or has a wake on.

What changes while events are pushed:

- The background sweeps leave GitHub alone, apart from one read per checkout every 20 minutes as
  the fallback for an event that never arrived.
- A person opening a thread, and any action that needs a fresh answer (a merge, a rerun), still
  read at once.
- Watched workflow runs (`run_monitor`), review requests and event routines keep their own timers.
  An outside scheduler can [watch for a routine's events](#routines) instead.

## An outside scheduler

A wake an agent set, a snooze, a routine's next run and a usage limit's reset each wait for a time. The server waits in
its own process, which is enough while it runs. A server that is stopped while idle fires nothing,
so with `GRAM_SCHEDULER_URL` set each wait is also registered with the deployment's scheduler,
which starts the server if it has to and calls back when the time comes.

The server tells the scheduler a key and a time, and nothing of what the wait is for:

```http
PUT <GRAM_SCHEDULER_URL>/timers/<key>
Authorization: Bearer <GRAM_SCHEDULER_TOKEN>

{ "key": "wake:6f0c…", "at": "2026-01-01T09:00:00.000Z", "atMs": 1767258000000 }
```

```http
DELETE <GRAM_SCHEDULER_URL>/timers/<key>
```

`PUT` replaces whatever the key held, and `DELETE` of a key the scheduler doesn't hold may answer
`404`. Keys are `wake:<id>`, `workspace-wake:<id>`, `snooze:<thread>`,
`routine:<workspace>:<routine>`, `limit:<thread>` (a thread waiting for a usage limit to reset),
`limit-reset:<workspace>` (a brief held, or new workers paused, until one does),
`recovery:<workspace>` (the next try at an orchestrator that stopped in error) and
`idle-compact:<thread>` (an
[idle compaction](AGENTS_AND_FEATURES.md#idle-compaction) due before the thread's prompt cache
expires), percent-encoded in the path. Redirects are not followed.

When a timer's time comes, the scheduler calls the server:

```http
POST /embed/v1/timers/fire
Authorization: Bearer <GRAM_EMBED_TOKEN>

{ "key": "wake:6f0c…" }
```

The answer is `{ "fired": true }`, or `{ "fired": false }` when nothing waits on that key: the wait
was cancelled or has fired already, and the scheduler drops it. A `limit:<thread>` key may be called
before its time, by a scheduler that learns that the account's limit was lifted early: the thread
tries its turn then, in batches when several are called together, and waits for the reset
again if the agent still refuses it. `GET /embed/v1/timers` lists what
is waiting now, as `{ "timers": [{ "key", "at", "atMs" }] }`, for a scheduler that wants to check
its copy.

What to rely on:

- **A server that is stopped takes nothing back.** Every wait it registered stays with the scheduler.
- **The server's store stays the record.** What is due, and for whom, is decided by the server from
  its own database. A call for a time that hasn't come by the server's clock is waited out, not
  obeyed, so a scheduler can't fire a wake early.
- **A restart re-registers.** A server that starts arms every stored wait again: whatever fell due
  while it was down fires at once, and the rest are registered again with `PUT`. Start the server
  before calling `fire`, or call again when it answers.
- **A scheduler that is down delays, and loses nothing.** A registration that fails is retried
  every 30 seconds while the server runs, and a wait whose call never comes ends by itself
  30 seconds after its time.
- A routine that waits for an event registers each of its looks at GitHub, a few minutes apart,
  unless the scheduler watches for the event itself.

### Routines

With hosted features on and both an outside scheduler and a decision hook, the server checks each
automatic run on a machine that names someone. It POSTs
`{ "routineStart": { "threadId": "orc", "person": "ada" } }` to the decision hook with
its usual bearer token. The thread is the workspace's orchestrator. The person is the
machine's person if it has one, otherwise its owner. The host checks access in the
workspace identified by the token. Reply with HTTP 200 and just `{ "mayRun": true }`
or `{ "mayRun": false }`. A refusal appears in the routine's history. A missing or
unreadable answer leaves the run due. The server asks again about once a minute for up
to ten minutes, then records a failure if it still has no answer. It checks before waking a stopped
machine and again at dispatch, including release of an automatic run's held brief.
Run now, machines without an owner, and installations without either endpoint keep
their existing behaviour.

The server also tells the scheduler which routines it has, so a deployment can list them while the
server is stopped, and can start it when a routine's event comes instead of every few minutes:

```http
PUT <GRAM_SCHEDULER_URL>/routines
Authorization: Bearer <GRAM_SCHEDULER_TOKEN>

{ "routines": [
  { "key": "routine:ws-1:nightly", "workspace": "ws-1", "workspaceName": "Web",
    "person": "user-7", "name": "Nightly audit", "when": "daily at 02:00", "state": "on",
    "nextRunAt": "2026-01-02T02:00:00.000Z",
    "lastRun": { "at": "2026-01-01T02:00:00.000Z", "outcome": "started" } },
  { "key": "routine:ws-1:ci", "workspace": "ws-1", "workspaceName": "Web",
    "name": "Fix main", "when": "when CI fails on main", "state": "on",
    "watch": { "event": "ciFailed", "repo": "acme/web", "branch": "main" } }
] }
```

- The body is the whole list, at most 500 routines, sent at start and whenever it changes. A routine
  that is no longer in it is gone. A routine's brief is never sent.
- `state` is `on`, `off` or `paused`, the last while its workspace is paused.
- `watch` names what an event routine waits for: `ciFailed` on a `branch`, or `prReady`, a pull
  request opened or marked ready for review. A routine without it is looked after by the server.
- The answer is `{ "watching": ["routine:ws-1:ci"] }`, the routines whose events the scheduler
  watches for: name only those whose events are known to arrive. The server goes on looking for the
  others by itself, and for one the scheduler no longer names. A scheduler that keeps no routines
  answers `404`; it is asked again every 15 minutes, since another may have taken its place.

- `person` is the subject whose machine the workspace's orchestrator is on, where it is someone's: the
  one the routine runs for. The answer may also carry `"off": ["routine:ws-1:nightly"]`, the
  routines to stop because that person is gone. The server turns them off as the user's switch does,
  before it looks at any, and tells the workspace's orchestrator. Someone can turn them on again.
  To have it ask at once, call it as for an event.

When such an event comes, the scheduler calls the server, starting it if it has to:

```http
POST /embed/v1/routines/look
Authorization: Bearer <GRAM_EMBED_TOKEN>

{ "keys": ["routine:ws-1:ci"] }
```

The call carries 1 to 500 keys and answers `{ "accepted": <keys> }`. It starts no run by itself: the
server looks at GitHub and decides, as it does after a look of its own, so a call that comes twice
or for nothing runs nothing twice. A routine that is watched for is still looked at once a day, for
a call that never came. After a call the server sends the whole list again, so a scheduler that
begins to watch for a routine's events calls once to say so.

### Pull requests waited on

A stopped server hears no repository event, so an agent waiting on a pull request would be told
only when its wake's fallback time came, up to a week later. With `GRAM_SCHEDULER_URL` set and
`GRAM_REPO_EVENTS=pushed`, the server also tells the scheduler which pull requests its agents wait
on:

```http
PUT <GRAM_SCHEDULER_URL>/repo-waits
Authorization: Bearer <GRAM_SCHEDULER_TOKEN>

{ "waits": [ { "repo": "acme/web", "number": 12, "kinds": ["pull_request", "check"] } ] }
```

- The body is the whole list, and replaces the last one: an empty list is waiting on nothing. It
  is sent seconds after the server starts and after each change, and carries at most 200, those of
  the threads last active.
- A pull request is in it while a wake (`schedule_wake` with `onPr`) or a dependency (`depends_on`)
  waits on it, and while a thread monitors its checks or reviews, babysits it or merges it when
  ready. A parked thread waits on nothing, nor does one in a paused workspace, and a pull request
  that merged or closed is waited on by nobody.
- `repo` is in lower case; compare it without regard to case.
- `kinds` are the kinds of [event](#pushed-repository-events) that can end the wait. An event of
  another kind needn't start the server.

For an event that matches, start the server and send it the event on `/embed/v1/repo-events`. The
wait stays registered until the server withdraws it: the server reads the pull request and decides
whether the wait is over, so a mistaken match costs one start and one read. A scheduler that
doesn't keep these answers `404`; the server carries on without, and offers the list again every ten
minutes.

GitHub names no number in a check on a fork's pull request, nor in a commit status, so neither
matches a wait. Those are seen when the server next runs, at the latest at the wake's fallback time.

Watched workflow runs (`run_monitor`), event routines and wakes on other conditions, such as a
branch moving, aren't in the list. They are looked at while the server runs, and by their own time.

### Pull requests waited on

A stopped server hears no repository event, so an agent waiting on a pull request would be told
only when its wake's fallback time came, up to a week later. With `GRAM_SCHEDULER_URL` set and
`GRAM_REPO_EVENTS=pushed`, the server also tells the scheduler which pull requests its agents wait
on:

```http
PUT <GRAM_SCHEDULER_URL>/repo-waits
Authorization: Bearer <GRAM_SCHEDULER_TOKEN>

{ "waits": [ { "repo": "acme/web", "number": 12, "kinds": ["pull_request", "check"] } ] }
```

- The body is the whole list, and replaces the last one: an empty list is waiting on nothing. It
  is sent seconds after the server starts and after each change, and carries at most 200, those of
  the threads last active.
- A pull request is in it while a wake (`schedule_wake` with `onPr`) or a dependency (`depends_on`)
  waits on it, and while a thread monitors its checks or reviews, babysits it or merges it when
  ready. A parked thread waits on nothing, nor does one in a paused workspace, and a pull request
  that merged or closed is waited on by nobody.
- `repo` is in lower case; compare it without regard to case.
- `kinds` are the kinds of [event](#pushed-repository-events) that can end the wait. An event of
  another kind needn't start the server.

For an event that matches, start the server and send it the event on `/embed/v1/repo-events`. The
wait stays registered until the server withdraws it: the server reads the pull request and decides
whether the wait is over, so a mistaken match costs one start and one read. A scheduler that
doesn't keep these answers `404`; the server carries on without, and offers the list again every ten
minutes.

GitHub names no number in a check on a fork's pull request, nor in a commit status, so neither
matches a wait. Those are seen when the server next runs, at the latest at the wake's fallback time.

Watched workflow runs (`run_monitor`), event routines and wakes on other conditions, such as a
branch moving, aren't in the list. They are looked at while the server runs, and by their own time.

## An object store

With `GRAM_OBJECT_STORE_URL` set, attachments, docs, pages, project scripts, finished checks' output, profiles' files, files sent with a reply, the shared folders and the files threads produce are kept in the deployment's object store as well as on the server's disk, so they outlive that disk and it can stay small. The data folder stays what the server reads and writes; the store is its mirror.

- An attachment is sent as it is uploaded, before the upload answers, and so are a message's files, a reply's and a workspace's profile, except a picture the companion took of a window, which is never sent (`docs/SECURITY_MODEL.md`). Every 10 seconds, and once more as the server stops, these folders are walked, and whatever is new or changed since it was last sent is sent: a doc that was saved, an image a tool call returned, a fork's copies.
- A file a thread produced in its checkout (a report, a screenshot it wrote) is copied to the store when it is recorded as an output, since a checkout doesn't outlive its thread.
- A thread on another machine: the file is checked and read on that machine, a part at a time through its host, and copied to the store under the same key, so it outlives the machine. Its path in the key is the path on that machine. This needs a host that names the `file-parts` feature; with an older host the file is neither recorded nor copied, as before.
- What a thread on another machine changed is kept each time that machine keeps the thread's work: after a turn, every few minutes of a long one, and as the machine is readied to stop. It is one JSON record per thread (`ThreadChanges` in `@gram/contracts`), replaced whole, with each of the thread's folders: its repository, branch, commit and time, and the diff against where the branch left its base, edits that weren't committed among them. Work already in the base is no longer in it, and a checkout with no base at its remote has only the edits that weren't committed. So a deployment can show the changes with the machine and this server both stopped, and `thread.savedDiff` reads it once the server restarted. Whoever may read the thread may read it; Gram checks nothing there.
- What a message to a thread can name is kept beside its changes, so it can be written with the machine and this server both stopped. `changes/<threadId>/commands.json` (`ThreadCommands` in `@gram/contracts`) holds the commands the thread's agent last reported, at most 500, with their descriptions cut to 300 characters. `changes/<threadId>/files.json` (`ThreadFiles`) holds the names of the files and folders in each of the thread's folders on other machines, read once its session has started and each time its machine keeps its work. Git-ignored files and those that look like credentials are left out, and a record holds 2 MB of names, the thread's own folder first (`more` on a folder that was cut). Each is written only when it changed. No machine is started for them: a folder that can't be read stays as it was recorded. As with the changes, Gram checks nothing about who reads them.
- A closed thread's attachments, outputs, changes and these names are deleted from the store with it, and so is anything the deployment keeps under `sessions/<threadId>/`. A doc, a page, a project's script file or a check's output that this server sent or brought back and that is gone from its disk is deleted from the store at the next walk, unless the whole folder is missing. An attachment missing on the disk is never taken as a reason to delete it in the store. What is still to be deleted is kept in `object-store-deletes.json`, with the server's state.
- A server that starts on a fresh disk lists these folders in the store, all but the attachments, and brings them back, the profiles first. It serves once that is done or 30 seconds are over, goes on with the rest meanwhile, and tries again what failed until all of it is there. An attachment is brought back when the transcript shows it, when a message with it is given to an agent, and when a fork copies it.
- What was written in the seconds before a server died, and isn't in the list above of what is sent at once, is lost with its disk: a doc or a page of the last 10 seconds.

The store is plain HTTP, and every call carries `Authorization: Bearer <GRAM_OBJECT_STORE_TOKEN>` when the token is set. A redirect is refused.

| Call                              | Meaning                                                |
| --------------------------------- | ------------------------------------------------------ |
| `PUT <url>/objects/<key>`         | Keep these bytes under the key, replacing what it held |
| `GET <url>/objects/<key>`         | The bytes, or `404`                                    |
| `GET <url>/objects?prefix=<p>`    | `{ "keys": ["<key>", …] }`: every key under the prefix |
| `DELETE <url>/objects?prefix=<p>` | Delete every key under the prefix; `404` is fine       |

| Key                                                   | What it is                                                                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `attachments/<threadId>/<file>`                       | A thread's attachment or stored tool image                                                                                                  |
| `docs/<workspaceId>/<docId>.doc`                      | A doc's record: its metadata line, then its Markdown                                                                                        |
| `changes/<threadId>/changes.json`                     | What the thread's folders on other machines changed, as last kept                                                                           |
| `pages/<workspaceId>/<pageId>/…`                      | A page's record and the files of its versions                                                                                               |
| `project-scripts/<file>`                              | A project's last good scripts, and the last error                                                                                           |
| `profile-homes/<folder>/profile.json`                 | The profile a workspace made for an orchestrator was started from                                                                           |
| `local-checks/<run>.log`, `<run>.log.evidence/…`      | A local check's output and evidence, once unchanged for 2 minutes                                                                           |
| `shared/<workspaceId>/<sha256>`                       | The contents of a file in a shared folder, under their own hash                                                                             |
| `shared-sync/<machine in hex>/<workspaceId>.json`     | What a machine's mirror and the folder last agreed on                                                                                       |
| `outputs/<threadId>/<16 hex of SHA-256(path)>/<name>` | A file the thread produced outside its attachments                                                                                          |
| `sessions/<threadId>/…`                               | The deployment's own: a thread's agent sessions it keeps so they outlive a machine. Gram never writes there, and deletes it with the thread |

Limits:

- A file over 64 MB is neither sent nor brought back.
- What was sent is remembered in `object-store.json` in the data folder. Without it (a fresh disk) everything on the disk is sent again, once.
- An output on another machine is copied only while that machine is connected and its host names `file-parts`. It is read into `object-store-staging` in the data folder, sent from there and removed; that folder is emptied at each start.
- An output copied to the store is not read back from it by the Files view; the deployment serves it from the store by its key.
- A record of changes holds at most 16 folders and 2 MiB of patches, the thread's own folder's first, and 512 KB for one folder: past that, files are listed without their patches. It lists at most 5,000 files of one folder and 2 MiB of names in all, and no file of a folder whose diff is over 8 MiB; its `note` says so. A credential file's patch is never kept, also when the file was renamed. A folder on this server's own machine, or one that wasn't made from a clone, has none. A write that fails is tried again every 30 seconds and as the server stops, for at most 10 seconds; what the store hasn't taken by then is lost with the server.
- A send that fails is tried again at the next walk, and an output's at the next time it is recorded.
- A delete the store didn't confirm is kept in `object-store.json` and asked again at each walk.
- A file is sent only from where it was when it was checked: one whose folder has since become a link is left out, and the log says so.

## A memory store

An orchestrator's memory is Markdown files under `orchestration/<workspaceId>/` in the data folder. With `GRAM_MEMORY_STORE_URL` set it is kept in the deployment's store instead, so the deployment can show, search and change it while the server is stopped. The store is the only copy: nothing is written to the disk. What memory allows doesn't change (paths, sizes, scrubbing, what workers see), and the server checks it before it sends anything. A store that takes changes from elsewhere holds them to the same rules.

The store is plain HTTP and JSON, and every call carries `Authorization: Bearer <GRAM_MEMORY_STORE_TOKEN>` when the token is set. A redirect is refused. `<url>` stands for this server's own memories; one server has several workspaces.

| Call                                           | Meaning                                                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET <url>/workspaces/<id>`                    | `{ "memory": <memory> }`, or `{ "memory": null }` when there is none                                               |
| `GET <url>/workspaces/<id>?known=<revision>`   | The same, or `{ "unchanged": true }` when memory is still at that revision                                         |
| `GET <url>/workspaces/<id>/versions/<version>` | `{ "files": [<file>, …] }` of a kept version, or `404`                                                             |
| `POST <url>/workspaces/<id>/changes`           | One change, made whole or not at all: `{ "memory": <memory> }` after it, or `409` when memory isn't at `expect`    |
| `PUT <url>/workspaces/<id>/versions/<version>` | Keep a version carried over from the disk, replacing what an earlier try left. `409` once the workspace has memory |
| `PUT <url>/workspaces`                         | `{ "workspaces": [<id>, …], "unmoved": [<id>, …] }`: what the server has, and whose memory it has not moved        |

```json
{
  "revision": "0b9c…",
  "version": "0002",
  "files": [{ "path": "MEMORY.md", "content": "…", "modifiedAt": 1767258000000 }],
  "versions": [
    { "version": "0001", "adoptedAt": 1767000000000, "files": 3 },
    { "version": "0002", "adoptedAt": 1767200000000, "files": 1, "basedOn": "0001", "source": {} }
  ]
}
```

`files` are the current version's, whole. `versions` lists every kept version with how many files it has; `source` is there when a memory update made it, and is kept as it was sent.

A change names what it expects and what it makes: `{ "expect": <revision or null>, "revision": <new revision>, "at": <epoch ms> }` and one of:

| Field                                                                             | What it does                                                         |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `"set": { "path", "content" }`                                                    | Writes one note of the current version                               |
| `"remove": "<path>"`                                                              | Deletes one note of the current version                              |
| `"adopt": { "version", "adoptedAt", "basedOn"?, "source"?, "files", "drop": [] }` | Adds a version, makes it current, and deletes the versions in `drop` |
| `"restore": "<version>"`                                                          | Makes a kept version current                                         |

- The store compares `expect` with the revision memory has (`null`: none yet) and makes the change in one step. After it, memory is at the change's `revision`. A change made elsewhere takes a new revision too, of at most 64 letters, digits, `_` and `-`.
- On a `409` the server reads memory again and works its change out again from what is there, so neither side overwrites the other. A change whose answer was lost is recognised by its `revision` and not made twice.
- `set` and `remove` keep the text they replace, at least the newest 20 per note. The server never asks for those.
- **Memory already on the disk moves by itself.** As the server starts, and whenever a workspace with no memory in the store is used, each version on the disk is sent with `PUT` (`files`, its note, and `history`: up to 4 MB of replaced texts as `{ "path", "at", "content" }`), then a `restore` with `expect: null` makes the current one current. Until that last call the workspace has no memory in the store. A current note that can't be read stops the move until it can; an older version or a replaced text that can't is left on the disk, and the log says so. The files on the disk are left as they were and not read again. Removing a workspace leaves its memory on the disk, found there as the server starts. The server says with `PUT <url>/workspaces` which workspaces it has and which are `unmoved`, removed ones included, and says it again within a minute of a change. A store that answers `{ "takesRemoved": true }` is then sent the removed workspaces' memory, so it knows they were removed before it holds it; with any other answer that memory stays on the disk. A store without that path (`404`) is not asked again until the next change. A store that takes changes from elsewhere refuses them for a workspace that has no memory yet.
- While the store can't be reached, memory reads as the server last saw it, and the store is asked again after 15 seconds, and a write fails and says so. A server that hasn't read it yet says memory can't be reached, never that it is empty.
- Taking the variable away, or turning Hosted features off, goes back to the files on the disk as they were left. What is written there meanwhile stays there: a workspace with memory in the store is not carried over again, so copy such notes by hand before you set the variable again.
- A body is at most 16 MB, unless files were put in memory's folder by hand; an answer is at most 32 MB.

## A GitHub route

A headless server (`GRAM_HEADLESS=1`) keeps the network tier: PR badges and checks, the CI monitor, merges and auto-merge, review bots and the default-branch watch all run `gh` on it. A deployment that gives the server no GitHub credential of its own sets `GRAM_GITHUB_ROUTE_URL`, and every `gh` the server runs reaches GitHub through that route instead.

- The server serves a socket at `github-relay/gh.sock` in its data folder and points `gh` at it (`GH_CONFIG_DIR`, with `http_unix_socket`). `gh` is given a placeholder `GH_TOKEN`, which is never sent on.
- Each request goes to `<url>/api<path>`, `<url>/uploads<path>` or `<url>/codeload<path>`, by the host `gh` asked for, with `Authorization: Bearer <token>` (the token file, when one is named, is read on every call) and `x-gram-upstream-host`. A redirect is handed back to `gh` as it came.
- A call made for one thread (`merge_when_ready`'s merge, `set_auto_merge`) carries `x-gram-thread: <threadId>`, so the route can act for that thread's person and check what it may do. Every call names one: the relay answers a call that names none with a `403` of its own and sends nothing on.
- A read (a `GET`, or GraphQL that names no mutation) carries `x-gram-can-wait: 1`, and over TLS also offers `x-gram-can-wait` as a protocol (ALPN) after `http/1.1`. A front that holds calls for a sleeping deployment may drop such a call instead of waking it: Gram reads again by itself. What changes something carries neither, nor do the reads a merge begins with and those of a run an agent waits on (`run_monitor`).
- The route answers as GitHub would: `gh` reads the answer as GitHub's.
- **A merge that wasn't made.** While Gram can't tell whether a merge went through, it launches no other merge into that base. A route that sent GitHub no merge answers `mergePullRequest` with a 4xx or 5xx status whose JSON body says so in `code`, beside `message`. What GitHub answered goes on in GitHub's own words, without a `code`. Of those Gram knows a short list that comes before any merge: not mergeable, a draft, a moved head, required checks or reviews missing, no permission. It then reads the pull request again, and the base is free only while that is still open at the same commit. Everything else stays unknown, "Merge already in progress" and a plain 4xx included.

  | `code`                     | Means                                         | What Gram does                                                                                                                                                                                                                                                                                                                                                                                                                                        |
  | -------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `merge_not_made`           | The host refused, and sent GitHub nothing     | Tells the thread why, and tries again once the head moves                                                                                                                                                                                                                                                                                                                                                                                             |
  | `merge_waits_for_approval` | A person was asked to approve this very merge | Keeps it armed and sends the same merge again after 2 minutes, then ever later up to every 10, for a day. A 5xx or a lost answer in between is tried again too, up to ten in a row, and while one of those may have merged the base stays held. A read of GitHub that fails, before the merge is sent, neither holds the base nor ends the wait. The route must find the same question then, not ask anew, and let the merge through once after a yes |

- Adding a repository (`projects.clone`) is made for no thread, so it asks GitHub nothing: the origin is filed, and the route answers for the repository when the first thread's machine clones it.

The route is refused on a server that runs work itself, which would hand its agents the same `gh`, and a route that is given and can't be used stops the server at start.

## Shared folders

Each workspace's shared folder (`docs/AGENTS_AND_FEATURES.md`, "Workspace shared folder") is kept in the data folder, at `shared/<workspaceId>/`, and what each machine's mirror last agreed on is kept in `shared-sync/`. With an object store both are copied to it (below). Without one, a deployment that keeps the data folder, or copies it, keeps them. The machines it starts need no setup: each host keeps its mirrors in its own folder, or in `GRAM_HOST_SHARED` when that is set, and the server brings them in step over the host's connection. When a machine is readied to stop (`/machines/stop/prepare`), its mirrors are brought in step once more, for up to 15 seconds, before the answer. A deployment can start its machines' hosts with `GRAM_HOST_SHARED_LAZY=1` so that each keeps a lazy copy instead of a full mirror: the host then names `shared-lazy`, and a round sends it the bodies of files of 256 KiB or less, newest first up to 64 MiB, and of files it already holds, and puts a `<name>.gram-remote` stand-in beside every other file. A stand-in is never sent up as the file, and an agent's delete of one deletes the version it names. `shared_get` and the files a message names bring bodies down, and past 2 GiB a copy turns the files asked for longest ago back into stand-ins. Off by default; see phase 2 as built.

### The shared folder's copy

With an object store, each shared folder is copied there every 5 seconds and once more as the server stops: the contents as objects, the versions through the calls below, under the same address and token. A deployment that answers `404` to them keeps no copy, and is asked again after an hour; one that keeps a copy it can't reach just then has to answer `503`.

| Call                                                  | Meaning                                                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET <url>/shared`                                    | `{ "projects": ["<workspaceId>", …] }`: the folders it has a copy of                                      |
| `GET <url>/shared/<workspaceId>`                      | `{ "last": <seq>, "bodies": ["<sha256>", …] }`: its last version, 0 before any, and the contents it holds |
| `GET <url>/shared/<workspaceId>/versions?after=<seq>` | `{ "versions": […] }`: at most 500 versions after that one, oldest first                                  |
| `GET <url>/shared/<workspaceId>/reads`                | `{ "reads": [{ "path", "at" }] }`: when each file was last read                                           |
| `POST <url>/shared/<workspaceId>`                     | A change, made whole or not at all, answered `{ "last", "kept" }`                                         |

A version is `{ seq, path, sha256, size, at, hostId, threadId, conflict, refused, cause }`; `sha256` is null for a delete. A change holds `after`, the last version the server thinks the copy has, and any of `versions`, `kept` (contents it has put), `dropped` (contents it no longer keeps) and `reads`, at most 500 of each. When the copy is at another version the answer is `409`, and nothing changes. With `setAside: true`, what the copy has past `after` is put aside first: the server's disk is older than the copy and goes on from there. `kept` in the answer names the contents the copy now holds; one it is just removing is left out, and sent again.

- **Order.** Contents are sent before the versions that name them, a page at a time. Contents that don't arrive within a minute are sent again later, after a minute at first and after an hour at most, and their version goes ahead without them. After one such failure, or a minute of uploads, a pass sends the other versions without waiting for their contents, which the next passes send. A machine's agreement is sent once the copy has every file it names. An agreement goes from the copy when its machine is gone or the folder got another name.
- **Coming back.** Before a folder is first opened after a start, the server compares its log with the copy. When the copy only goes on from where this disk ends (an empty disk is one that ends at 0), the server fetches what came later, writes the files, and then their versions with their numbers. A file on the disk that neither side's log knows is left as it is. On a disk with no version at all the machines' agreements come back too, so a file deleted meanwhile stays deleted; not when a file is missing or was changed here. A start that is cut off does it again.
- **When it can't.** Until the copy answered, the folder here isn't opened. A thread on another machine that holds an earlier copy starts on that one after 3 seconds, or at once when the copy can't be reached, and it is brought in step once the folder is back. When a write of its replaces a version newer than that copy, the thread and the orchestrator are told, and `shared_restore` brings the version back. Any other thread waits, and starts without its shared folder when the copy can't be reached; the next one asks again. A large folder takes as long as files keep coming, sixteen at a time; after a minute without one the try ends. What was fetched by then is kept for the next. One that asked and stopped waiting doesn't end it.
- **When they went different ways.** The server goes on with its own disk from the last version both have, and sets the copy's later ones aside. With no version in common it sends nothing and logs that, once an hour.
- **What isn't copied.** The contents of a file over 64 MB, those the server had no room to keep, and those the store refuses (`400` or `413`): the version is copied without them. Files the shared folder's own rules hold back, and a version whose hash isn't one, aren't copied at all.
- **A stop.** As the server stops it lists each folder once more, sends what is new, and then the other folders' files. That takes up to 45 seconds, so give the server a minute between the signal and the kill.
- **A removed workspace.** Its copy stays until the deployment deletes it.
- **How far behind.** A logged change is in the copy within seconds, after its upload; slow uploads add up to two minutes. The data folder stays the source.

## Hosts on demand

A headless server runs no work itself: a thread needs a machine. With `GRAM_HOST_PROVIDER_URL` set,
the deployment can start one for the person who asks, and the server places that person's work on
it and nobody else's.

**A person asks.** A person signed in through the proxy sends a plain HTTP request, which the proxy
signs and can bind to that one request (its method, path and the hash of its body):

```http
POST /machines/on-demand/start
{ "repositories": ["acme/web", "acme/api"] }
```

A viewer is refused. A person whose machine is online is told so, and nothing is asked. Otherwise
the server asks the provider, passing the proxy's statement on exactly as received, as the
provider's proof that this person asked:

```http
POST <GRAM_HOST_PROVIDER_URL>/hosts/start
Authorization: Bearer <GRAM_HOST_PROVIDER_TOKEN>

{ "kind": "personal", "owner": "<person>", "options": { "repositories": [...] },
  "proof": { "statement": "…", "method": "POST", "path": "/machines/on-demand/start", "body": "…" } }
→ { "hostKey": "<the provider's name for this host>" }
```

**Choices before it starts.** A provider may offer the person things to pick first, such as the
machine's size or processor, within whatever limits it keeps. The server asks it, at most every 30
seconds per person, when that person reads their status:

```http
POST <GRAM_HOST_PROVIDER_URL>/hosts/choices
{ "owner": "<person>" }
→ { "choices": [ { "id": "size", "label": "Size", "default": "small",
                   "options": [ { "id": "small", "label": "Small", "detail": "1 CPU · 2 GB" },
                                { "id": "xlarge", "label": "Extra large", "available": false,
                                  "note": "Above your team's limit" } ] } ],
    "note": "Your organisation allows up to Large." }
```

A 404, or no answer, offers nothing, and the machine starts as before. Ids are short
(`[a-z0-9-]`, at most 40), at most 6 choices of at most 8 options each; an option the person may
not pick is shown, locked, with its note. They are asked again after a start. The New forms show
them on one **Runs on** chip, named by the first three choices (an option's `short` label where it
has one), and its popover changes any of them, whether the machine runs or not. The person's
start then says what they changed from each `default`,
`{ "repositories": [...], "choices": { "size": "large" } }`, and the provider gets it in
`options.choices`; a choice left alone follows the provider's default. The proof binds the
person's own body, so a provider reads the picks from `proof.body` and checks them against its
limits again: the chip's locks are only a courtesy.

A provider can also say, per choice, what the person's machine has now (`current`) and what the
default is when the person keeps no pick of their own (`fallback`); `default` is then that person's
own pick where they keep one. With `"keeps": true` on the answer, it keeps picks for people:

- each choice says whether its value is the person's own or the default, with a way back to the
  default, and "Reset all to defaults";
- a start may carry `"keep": true` ("Keep as my default"), passed on in `options.keep`: the
  provider keeps the picks in it as that person's own, and a pick equal to `fallback` drops theirs;
- `POST /machines/on-demand/preferences` with `{ "choices": {...} }` keeps picks without a start.
  It reaches `POST <url>/hosts/preferences` with `{ owner, choices, proof }`; a 404 there means
  the provider keeps none.

**Starting it again with other picks.** A person whose machine is online and who changes a choice
it has (`current`) is offered to start it again with them: their start carries `"restart": true`,
and reaches the provider with `options.restart` even though the machine is online. The provider
decides how: readying the machine to stop (`/machines/stop/prepare`), keeping its disk, and
reporting progress as for any start. Without `restart`, a start of an online machine asks nothing.

`POST /machines/on-demand/stop` asks `<url>/hosts/stop` the same way, and
`GET /machines/on-demand/status` answers the person with their own machine, the start's progress
and the provider's choices.
Nothing else starts one: an agent, a skill or a repository's instructions have no path to these.

**The provider registers the host** as any provisioned host ([Provisioned hosts](PROVISIONED_HOSTS.md)),
naming the person in `owner` and `onDemand: "personal"`. From then on:

- a thread that person starts with no machine named goes on their own machine while it is online,
  and on no other machine: with none of theirs online they are asked to start it (the composer's
  start card), never placed on a shared host or one started for something else;
- a host started for the threads placed on it by name (`onDemand: "thread"`, an automated run's,
  say) takes only those threads and their workers. It names its `owner` as every host started on
  demand does: a person's subject, or one no person signs in with, such as the run's own, with
  the one person who may reach it besides in `person`. With an owner of no person's, its threads
  and their agents link to nothing of that person's. New work is placed on it by name only by its
  owner's threads and by the platform's own service call (`POST /threads/from-profile`), which
  carries no person; the person in `person` reaches it and places nothing on it;
- a worker goes on its orchestrator's machine: when it names none, and when it names "local" (this
  server runs nothing itself). It names another machine only if that machine is the same person's
  own; a machine started for other work, another person's, or (on a headless server) one that says
  no kind is refused before any approval card or checkout;
- a host started for one person is never anyone's default, and work that names it for anyone else
  is refused;
- a thread is its host's owner's, and nothing else makes it anyone's. Threads that work together
  are one person's: a worker is spawned only on a host of its orchestrator's owner (or on no
  one's under no one's), a thread joins an orchestrator only on such a host, and a thread moves
  only onto a host of the same owner. So a workspace's orchestrator and its workers never span
  two people;
- ownership is checked at two places that every path passes:
  - **where a host or session is reached.** Machine lookup (every terminal, by thread or by
    terminal id, a kept one included; its Sign in shell; keystrokes; files; git; folders) and
    session opening refuse another person's host. Deliveries to a session already open (a send,
    steer, notice, interrupt, answer, restart, fork, close) are refused for another person's
    thread, in any route: an RPC, `POST /asks/answer`, a workspace's task or an agent's tool. An
    RPC that names a thread or a workspace is resolved to its owner first, and so is the target
    of what names it otherwise: a closed thread reopened (its stored record), a workspace saved
    or edited (its orchestrator). Changes to a thread's record or session outside a delivery (an
    archive, directory grants, a reload, a queue edit) pass the same rule. A reopened thread
    comes back on its own host, and links again only to threads of the same owner. Another
    member still reads what the workspace shows; a call with no signed-in person reaches no
    one's host. A host started on demand that names no owner (registered by an older build) is
    reached by the server's own work alone. The server's own work is told so explicitly, where the
    server starts: a call that says nothing of whom it is for is no one's;
  - **where work is kept for later.** Durable work records who it was written for, and every
    attempt, a retry after a restart included, runs as them, never as the server's own. A
    thread's queued input keeps its writer beside it (whoever wrote, edited or replaced it last),
    and each item is admitted again as its writer just before it is sent, on a live session or
    after a restart; one whose writer may no longer reach the thread is dropped, and one kept from before writers were recorded is taken
    as no one's in particular. An owed answer to a worker's question that its maker may no longer
    give is settled undelivered;
- an agent's tool call is made for its own thread's host's owner. It is never read from the call's
  input, nor taken from whoever's request began the turn;
- some orchestration features don't work on a person's host in this version, and are refused
  there: feature stages and groups, and holding a low-priority spawn until a usage limit resets
  (the spawn starts or asks, as a normal one does);
- a person with no machine of their own is told to start one, where before they were told to join
  one.

**The provider reports progress** while it starts the host, on `POST /embed/v1/hosts/progress`
with `{ owner, hostKey, phase, step?, message? }`. `phase` is one of `starting`, `booting`,
`joining`, `ready`, `stopping`, `stopped` or `failed`. Only a host key the server asked for, for that
owner, is taken: anything else is `404`. Progress is kept in memory, for the person's status.

### Workers' own machines

An orchestrator on a person's host may ask for a machine of a worker's own, through `spawn_worker`'s
`sandbox`: `{own: true, size?, architecture?, isolation?, environment?}` asks for one (each by the
provider's own id for it; `isolation` is how strongly it is kept from other machines), `{shareWith}` places the worker on one
it already has (by machine name or a worker's thread id), `{shared: true}` packs it onto any of
its shared machines with room ([several workers on one machine](#several-workers-on-one-machine)),
and `{own: false}` keeps the worker on the orchestrator's machine. Left out, the workspace's
default applies. Workers share a hosted worker machine unless a saved choice or policy says otherwise. `reason` says in a sentence why the
work needs that machine; the worker keeps it with the machine, how it was packed and what was
named as `spawnedBy.placement`, and `list_workers` gives it on the worker's row. This is the one path by which an agent, not a person's own request, starts a
host, so the provider holds it to what the person and their organisation allow:

- the server asks `POST /hosts/start` with `{ kind: "worker", owner, name, options: { orchestrator,
  title, choices: { size?, architecture?, isolation?, environment? }, repositories? } }` and no proof. `owner` is the owner of the
  orchestrator's own host, never read from the call. `name` is `worker-` and 10 hex characters,
  the same for a retry of the same spawn, so a provider should treat a second ask for a name it
  holds as the same machine;
- `repositories` is the repositories the machine is started for, so a provider may start it from a
  disk prepared for them: GitHub's `owner/name` (as the repository's recorded `origin` spells it,
  case included, which is how the machine's host names its clone) of each repository of the
  workspace's that the worker is briefed to work in, its `project` and its `alsoIn`, at most 8.
  A move to a new machine names those the worker has worktrees in. It is sent only for a machine
  of the worker's own (`own`, `exclusive` or `dedicated`), never for a `shared` one, which later
  workers bring other repositories to. It is left out when none is on GitHub, and when there are
  more than 8 (never a list cut short). A repository outside the workspace isn't named: the start
  comes before the user is asked to add it. A provider that doesn't know the field ignores it;
- `200` starts it. The provider registers it on `/machines/provision` under that `name`, with
  `owner` and `onDemand: "worker"`, and the server waits up to five minutes for it to come online;
- `409` is over the person's total: `{ message, asked?, inUse?, total?, machines? }`, CPU and memory
  as `{ cpu, memoryGb }`, and the worker machines the person has as `{ name, size?, architecture?,
  running, holds?, released?, workers? }`: whether it takes room of the total now, whether its work
  was said to be over, and how many workers are seated on it. Nothing starts: the orchestrator is
  refused with `over_total`. It leads with the machines that hold room with no worker on them, to
  share or release, then what is in use and which of its workers are on which machine that holds
  room, with stopped machines counted in a line, and decides whether to wait, share one, run the
  worker on its own machine or ask for less. A provider that doesn't say `holds` is read by
  `running`;
- `403` or `404` is not allowed, with the provider's `message`.

A worker host is placed on only by its owner's orchestrators, and is never anyone's default. Pausing
it when idle, waking it when its worker is messaged and reclaiming it later are the provider's.

When its work is over the server says so (`embedding/worker-machine-release.ts`). Every ten
minutes it looks at each worker host online for half an hour or more: once no open thread placed on
it is at work (every worker there is finished as the ledger reads it, with its pull requests merged
or closed, delivered or archived, or closed with its worktree), it asks `POST /hosts/release` with
`{ kind: "worker", owner, name, released: true, reason: "finished" }`. Should one be at work there
again, a worker reopened, it asks the same with `released: false, reason: "working"`, so the
provider keeps the disk. Each is told once; after a restart it may be told again, which a provider
takes as the same word. `404` means the provider keeps none of this.

A hosted server a desktop app signed in to is told the same through the app. Releases of machines
online go first, as they hold room until told. A release told is told again after an hour while
its machine is online, and after six once the release stopped it. One the app couldn't send because
the computer is signed out of that server is sent again within minutes of signing in, never after a
wait that grows. Every half hour the server's own list of the person's machines (`machines`, with
`all: true` where it knows the field) is held against what is registered here: a machine there that
this app forgot is released once every thread here placed on it is over and no worker is seated on
it (`embedding/worker-machine-reconcile.ts`).

A worker host can hold a larger size for a while (`request_resources`,
`orchestration/request-resources-tool.ts`). A worker asks for its host before a heavy step,
such as a full check, a big build or a long test run. The server
asks `POST /hosts/resize` with `{ kind: "worker", owner, name, size, holdMinutes?, reason? }`. `size`
is one of the provider's size ids, or `null` to go back to the size the host started at. The
provider answers `200` with `{ state, size?, start?, until?, message? }`:

- `state` is `grown` (in force now), `waiting` (its node applies it once it has room), `releasing`
  or `released` (going back, or back), or `infeasible` (it can never hold that size, and kept the
  one it had);
- `until` is when the hold ends and the host goes back by itself.

Any other answer is a refusal, with the provider's `message`: over the person's total, past what
the organisation allows, asked too often, or `404` and `501` where hosts aren't resized. Which sizes
there are, and what each holds, are the provider's.

**Heavy steps take turns on a machine.** A machine holds the largest size any of its workers
asked for, not the sum, so two heavy steps can fill what one asked for, and the kernel then ends
the hungriest process there, whoever's it is. So the server runs one heavy step at a time on a
machine (`orchestration/heavy-turns.ts`; on an 8 GiB machine one step added 1.5 to 2.7 GiB to the
2.2 GiB three resting workers took), two while it holds `xlarge`, and one whatever its size for an
hour after its host reports a memory kill (`orchestration/memory-kills.ts`).

- A worker on its orchestrator's own hosted machine (`onDemand` `personal` or `thread`) takes turns
  the same way, in one line per machine. That machine's size is fixed, so the provider is asked
  nothing: the answer is `turn`, or `released` once given back. The holder's title is told only to
  a worker of the same orchestrator. A machine somebody joined, or this computer, has no turns.
- `start_job` with `heavy: true` takes a turn that lasts as long as its command: it is given back
  when the job exits, is lost or fails to start, and after 120 minutes at the latest. While another
  worker holds the turn it starts nothing and answers `queued`; once told its turn came, the worker
  has five minutes to call again before the turn passes on. One heavy job per worker at a time. A
  worker on a machine without turns just runs the job.
- An ask past that answers `queued`, with who holds the room, until when, and `askAgainAt`, and
  asks the provider nothing. The waiting worker gets a wake of its own at `askAgainAt`, which
  outlives a restart of the server, telling it to ask again; the line itself is kept in memory, so
  after a restart the first to ask again gets the room.
- A turn lasts the minutes asked (30 by default), or the provider's hold if that ends first: a
  provider may keep a shared machine's size far longer than one step. It is held whatever the
  provider answers, a refusal included, since it guards the machine's memory, not the resize.
- A holder that asks again while another waits keeps the time it has (`notExtended`), so one
  worker can't hold the room ahead of the line.
- When a hold is given back (even if the provider's answer to the give-back fails) or runs out,
  the next in line gets its resize asked for it and a note steered into its thread saying its room
  is held, and its wake is dropped. A note that can't reach its worker gives the room back and
  moves the line on.
- A worker whose step was killed twice in an hour, more than two minutes apart, while it held the
  room and no other thread had a command running on the machine, gets `xlarge` asked for it for 30
  minutes, within the provider's own limits, and is told either way. A kill reported with a time
  ahead of the server's clock counts as now.
- A workspace whose `heavySteps` is `grow` asks `xlarge` for an ask that would wait, once, while the
  machine doesn't hold it yet, and waits if the provider can't grow it now, saying why. The user sets it under Settings → workspace (Heavy
  steps) or on a `settings_propose` card; the orchestrator sets it itself with `heavy_steps`, which
  records that it did, when and why (`heavyStepsSet`), shown beside the setting until the user
  changes it. `worker_machines` shows each machine's memory kills in the last hour
  (`memoryKills`).

While a worker host is online with work, the server also measures, observe only, whether it could
have been paused (`embedding/idle-measure.ts`): every minute, whether each thread on it is at rest
with no queued send, open question, background task or busy terminal, no wake that reads the machine
itself, and a last save that reached the remote; which of those held it when not (what waits for an
agent that can't run its model doesn't count, for a day after it was refused); and what each
wait waited for (the user, the orchestrator, CI or review, a run monitor, `schedule_wake`, a
provider limit, or unknown). Each cold wake is timed from what wanted the host to the host's
return, its folders being ready and the first turn of the work that waited on it (a send or
delivery queued, or a session waiting, while the host wasn't ready), with a provider limit's wait
counted apart. A wake that is ready with no work waiting on it, such as one a draft or a wake's
lead asked for ahead, is recorded as `noWork`: no later turn on the host is timed as its first.
The measurements are kept for two weeks in `remote-access/idle-measure.json`, each wake is
logged as `machine resume timing`, and an hourly `idle machine measurement` log line sums up the
last week and hour: eligible machine-minutes after a warm minute, minutes blocked by gate and
blocker, and the resume latency's p50 and p95. Desktop-relayed hosts are measured only while the
desktop runs.

**Idle pause** (`embedding/idle-pause.ts`). A worker host this server was given on demand is asked
paused once it has passed every gate below at each sample for 10 minutes in a row, in one run of
the host. A failed gate, a missed sample or a host that came back as another run starts the count
again.

- It is eligible: every thread on it at rest, with no queued send, open question, background task,
  busy terminal, local wake or unsaved work.
- It carries one worker alone, not placed to share the machine, with no spawn on its way to it.
- That worker waits only on CI, a review or a `schedule_wake`, with no timed wake due within 10
  minutes.
- It is not wanted, readied to stop, owed a resume or moving.
- Its host names `stop-detached`: its unforced stop also waits for work no session or terminal's
  foreground shows. That is a job left in a terminal's background, a process listening on a port
  that isn't the host, one of its agents or one of the host's own ancestors, and a process started
  after the host and left behind (taken up by init or by an ancestor of the host). A sweep that
  fails or can't be read whole is not idle. A host from before is never paused.

The server asks `POST /hosts/pause` with `{ kind: "worker", owner, name, reason: "idle" }`.

- **Accepted** (`2xx`): the provider readies the host to stop with the stop handshake
  (`/machines/stop/prepare`), not forced. It stops the host's compute only on an answer that says
  `idleChecked`, with every folder safe; otherwise it takes the stop back (`/machines/stop/cancel`).
  The server says `idleChecked` only for an idle answer to a stop not forced, from a host that
  names `stop-detached`. While the stop is being readied, the host is held as being readied: a
  session that wants it meanwhile waits for it and asks for it once it is stopped. That hold is
  no stop, so a connection lost and made meanwhile owes the host no resume. Not forced, a
  shared folder whose last flush left a file unsent, couldn't say or ran out of time is not idle,
  and neither is a stop taken back before it is answered, nor one of a host a spawn holds a seat on.
- **Refused** (`409` with a `code`, such as `released`, `not_running`, `shared` or `untracked`): it
  is asked again after another 10 minutes passing every gate.
- **Pauses none** (any other `404`, as from a provider without the route): nothing is asked for an
  hour. A `404` with `code: "no_machine"` is a refusal for that machine alone.

The host comes back as any stopped host does: a session that wants it waits for it, and the
provider starts it again on its disk. A hosted worker host that is away, whose threads have owed
it work (a queued message, a wake past due) for 30 seconds with nothing wanting it, is asked for,
however it went away and whatever its pause's record says.

In the desktop app, a worker host relayed from a server the app is signed in to is paused the same
way, whatever its worker waits on (`embedding/signed-in-pause.ts`). Its provider can't reach the
host, so the app's own server readies it, not forced, and takes the stop back unless the host says
`idleChecked` with every folder safe. It then asks the provider to pause that run
(`pause`, with `sandboxId`, `generation` and `notAfter`). The provider answers `{paused: true}`, or
`{paused: false, code}` and the host works on; a `404` means it pauses none. When the answer is
lost, the host stays readied until the ask can no longer act, and then takes work again if it still
runs. An app that is closed asks nothing.

Each pause is followed until its host is back, and its wake to the first turn. A host counts as
paused only once it is away after its stop handshake readied it, so a connection that drops and
dials again is no pause. A pause counts as lost when its wake is given up on, or when work has
waited on the paused host, counted from when it was first seen queued, for two minutes with
nothing wanting it. The hourly line's `pause` section says how many were asked, answered, paused
or kept, the paused minutes, the wakes (those with no work waiting, `noWork`, apart), lost wakes,
restore errors, and the woken hosts' resume segments (`session` is ready to the first turn of the
work that waited).

### Several workers on one machine

An orchestrator decides how tightly its workers are packed onto hosted machines, spawn by spawn.
A worker on a machine that is already running starts in seconds, where a new machine takes most of
a minute, and a reviewer placed beside its author can read the author's worktree (`readAlso`).

| `sandbox`                             | Where the worker runs                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `{own: true, …}`                      | A new machine of its own. Another worker is placed there only by naming it.                              |
| `{own: true, exclusive: true, …}`     | A machine of its own that is never shared.                                                               |
| `{shared: true, …}`                   | Any of the orchestrator's shared machines with room and the same picks; with none, a new shared machine. |
| `{shareWith: <thread id or machine>}` | The machine named.                                                                                       |
| `{own: false}`                        | The orchestrator's own machine, whatever the default says.                                               |
| left out                              | The workspace's saved `workerPacking` or the provider's default, falling back to `shared`.               |

- **Default placement.** Together shares a hosted worker machine. One each starts a separate
  machine for each worker. The provider's rules take precedence, including a requirement for
  dedicated machines. Saved choices stay in the charter, including `own` and `orchestrator`.
  Without a provider, a spawn naming no place runs on the orchestrator's machine. Older clients
  stored the orchestrator option as an absent choice, so it follows the new default.
  Saved `workersPerMachine` and `heavySteps` values still apply within provider limits.
- **One decision.** Every way a worker comes to a workers' machine goes through one decision
  (`orchestration/worker-placement.ts`): each form of `sandbox`, `spawn_worker`'s `machine` naming
  such a machine, the making of the worker's folder there (so a held brief started later or a
  routine's spawn is decided as a tool call is), and a thread taken on as a worker while it is on
  one. It checks whose the machine is, how it may be shared, its picks and its cap, and holds the
  worker's seat. A Gram where nothing is set up to decide places no worker on a workers' machine
  at all.
- **Whose a machine is.** A machine is its claim's: the orchestrator it was asked for, how it may
  be shared (`own`, `exclusive`, `shared`) and the picks it was asked with, written down beside
  the joined machines as it is asked for (`worker-machine-claims.json`) and never rewritten. It is
  not read off whichever workers are on the machine, so a worker closed, a worker taken on by
  another orchestrator or a name worked out again changes nothing of it. Only that orchestrator
  places workers there. A machine from before claims were kept gets its claim once, from the
  workers whose spawns named it; one nothing speaks for takes no worker beside those on it, so a
  lost file closes machines to sharing and never opens one.
- **A name is exact.** A workers' machine answers to its exact name or id and to no other
  spelling: the spawn and the planner read a name with the same resolver
  (`service/machine-named.ts`), and the decision is made on the machine found, not on the words.
- **A machine of its own carries one worker's choice.** An `own` or `exclusive` spawn that comes
  to a machine a worker is already on, or on its way to, is refused, whatever led it there (the
  same project, feature and title with no `clientRequestId`, say). A machine asked for as
  `exclusive` carries the one worker it was asked for, for life, known by the seat written into
  its claim: no other spawn is placed there even once it stands empty (its worker archived or
  closed). One asked for otherwise never becomes exclusive. A retry of one `clientRequestId`
  holds the seat its first try did, and so the same place: each try holds it as itself, and the
  seat is given up only when the last of them lets go.
- **The shared pool.** A machine is one of an orchestrator's shared machines when it was asked
  for with `shared`. A spawn joins one with the same picks (size, architecture, isolation,
  environment) that has room, as this Gram counts it and as its provider holds seats there: a
  machine whose provider holds seats for workers nobody here knows of is passed over, and with
  none left a new shared machine is started. Machines asked for with `own` are reached only by
  name. `shareWith` naming a full machine is refused with the orchestrator's other machines that
  have room, and how many free slots each has.
  Spawns that come while a new shared machine is still coming up join it, so a burst fills one
  machine instead of starting several: each takes a seat as it is resolved, before any approval
  card, and a seat never used lapses after ten minutes.
- **The cap.** A machine carries at most what its provider says a machine of that size is for,
  lowered by the workspace's `workersPerMachine` (1 to 8), and 4 where the provider says nothing.
  Counted: everyone who holds a place there (the machine's claim keeps them, `occupants`: a
  worker by its seat, a thread with none by its id), a worker or one that was detached from its
  workspace, and the seats of spawns under way, but not the resting: workers done with nothing
  pending (no wake, watch, request or turn under way). Only the placement decision gives a
  place, and a place is let go once its thread is archived and at rest, closed or moved away.
  One archived while something still goes on in its session keeps its place until that ends.
  A resting worker keeps its folder, its session and its place there, so one messaged back to
  work opens as it did; it may then take the machine over its cap, by one for each resting
  worker that comes back, until enough of the workers there finish or are archived. Its seat
  is taken again on the seat upkeep's next look at the machine (within about twelve minutes:
  a look every ten minutes, on a two-minute pass) where the provider has room; while it is full
  the worker runs without one, and it is tried again on each look. As a
  worker takes its seat, the seats of the workers there that hold no place (archived and at rest,
  or resting) are given up in the same call, so the provider counts the machine as this Gram
  does. The decision is made again as the spawn goes ahead, after any approval
  card, and once more as the worker's folder is made. Each spawn is counted once: its seat is on
  its placement, so its own reservation and the worker it becomes are one place.
- **No session without a place.** No session opens on a workers' machine for a thread that
  holds no place there: the question is asked where every session opens
  (`SessionPolicyPort.admitting`, in the runtime's one open path), and a thread without a place
  is decided at that moment or refused. So whatever leads a session to open is held to the same
  decision: a message to an archived worker, a close undone, a thread started on the machine by
  hand. A thread that is no orchestrator's worker gets a place only alone, and never on an
  exclusive machine. A thread without a place is not counted against those that hold one.
- **Coming back from the archive.** An archived worker gave its place up, and is decided again
  as it comes back: any edit that unarchives a thread whose folder is on a workers' machine asks
  the same decision first (`ThreadRuntimes.updateThread`, whoever makes the edit), and where the
  machine has no place for it the thread stays archived. The decision holds for the row it was
  made for: one that changed hands or moved before the edit was stored stays archived too. A thread that is no orchestrator's any
  more comes back only to a machine nobody else is on.
- **`shareWith` checks its picks.** A size, architecture, isolation or environment named with it
  that differs from what the machine was asked with is refused; naming none takes the machine
  as it is.
- **Taking a worker on.** A thread on a workers' machine may become another orchestrator's worker
  only while it is alone there. The machine stays the orchestrator's it was asked for: the new
  orchestrator places nothing beside it, and neither does the first while the other's worker is
  there. Taken on by the machine's own orchestrator, it is placed as any worker named there is. A
  thread is never moved onto a workers' machine by being taken on.
- **Release and a worker on its way.** A machine's release is begun only while no spawn holds a
  seat on it, asked as each release is sent and not as the pass was decided. Every placement,
  by whichever road (a spawn's `sandbox`, `machine`, a held brief or a routine's spawn reaching
  the service, a thread taken on, an archived worker coming back), holds its seat and then waits
  out a release that is on its way, and the pass takes that release back before any folder is
  made.
- **The ledger.** `list_workers` gives each worker on a machine its `packing` (`own`,
  `exclusive`, `shared`, `named`) and the other unfinished workers there (`sharesWith`), and each
  machine its `workers`. `worker_machines` gives each machine's cap, room, size and who is on it,
  to an orchestrator for all of its machines and to a worker for its own. Its `room` is the
  free slots a spawn finds: resting workers take none, and seats the provider holds for nobody
  here take theirs.

**What workers on one machine share.** Everything but their worktrees and temp folders. They
run as one user in one container: one home folder, one process table, one set of ports, one disk
and the machine's memory and CPU. Each thread on a joined machine gets a temp folder of its own
as `TMPDIR` (`host/sessions.ts`, `threadTmpDir`), whichever agent runs it, so two workers never
meet in a temp file of the same name: Claude Code and the agents started once per session (Grok
Build, Antigravity) get it as their process's environment; Codex, which serves every session
from one process, gets it on each command the thread runs (`shell_environment_policy.set` in the
thread's config); OpenCode serves a thread that has one from a server of its own. It separates
accidents, not access. The home folder stays shared: it holds the agent's sign-in and settings,
git's and the toolchain's, which an empty home per worker would lose. A worker can read and
change another's files, read what another's tools stored or exported, and signal its processes.
Each has its own worktree in the machine's clone, and the prompt tells a worker on a shared
machine to bind ports of its own, to install nothing globally and to leave other workers'
folders alone, which guards against accidents and nothing more. Nothing here limits one
worker's memory or CPU: a build that outgrows the machine is the provider's to kill, and a
worker asks for room first (`request_resources`, which on a shared machine is that worker's own
hold). So work that reads what outsiders wrote (web pages, other people's issues or pull
requests), or that holds a secret of its own, gets `{own: true, exclusive: true}`. Separating
workers on one machine (a home each, confinement to their own folders) is not built.

**What the provider keeps.** A provider may keep who is on each machine, and then holds a machine
to rules this Gram alone could get wrong. It says so in its choices answer:

```json
{ "sharing": { "workers": { "large": 4, "xlarge": 8 }, "size": "large" } }
```

`workers` is how many workers a machine of each size is for, and `size` the size a machine
starts at when none is named. `packing` (optional) is what the person's policy allows:
`{ modes, default?, workersPerMachine? }`, with `modes` among `dedicated` and `follow-use`
(`shared` is read as `follow-use`). An empty `modes` is a policy too, one that allows neither;
a list of none this Gram knows says nothing. A `{shared: true}` spawn needs `follow-use`, a
`{dedicated: true}` one `dedicated`, and either is refused (`packing_not_allowed`) before any
machine is asked for; `{own: true}` and `exclusive` are always allowed, and an own machine
takes no second worker where sharing isn't. A machine carries at most `workersPerMachine`, and
one where sharing isn't allowed carries one. Settings → Workspace greys the choices it doesn't
allow, with why. A provider that says nothing of `sharing` is sent none of what
follows, and this Gram's own cap is all that bounds a machine.

- `POST /hosts/start` carries `options.sharing: { mode }`, `own`, `exclusive`, `dedicated` or
  `shared`, which the provider keeps with the machine. A `dedicated` machine carries one worker
  at a time: another is placed there, by naming it, once it stands empty.
- `POST /hosts/workers` `{ kind: "worker", owner, name, orchestrator?, attach?: { worker,
  environment? }, detach?: [seat] }` takes a seat for a worker (`worker` is an id this Gram makes
  for it, kept as `spawnedBy.placement.seat`: every worker on a workers' machine has one, as
  this Gram's own name for its place, and only a provider that says `sharing` is ever told it),
  gives seats up, or with neither reads them. `200
  { workers, cap?, size?, mode? }`. `409 { code, message, cap?, workers? }` refuses the seat:
  `machine_full`, `exclusive`, `other_orchestrator`, `environment_mismatch`, `released` or `pausing` (it is being put to rest). The
  spawn is then refused in the provider's words, and a machine it started is given back. `404`
  or `501`: it keeps none. A `machine_full` for a machine under its cap carries `reason`:
  `headroom` (too little memory left for one more heavy step) or `unmeasured` (no fresh reading
  of it). A `{shared: true}` spawn, or one the workspace packs by default, then goes on
  another shared machine with the same picks: one a spawn beside it is bringing up, where that
  has room, else a new one, asked for once. One refused again on a machine it joined gets a new
  one; one refused on a machine it started is refused, so no spawn starts more than one. A spawn that named the machine is refused, and so is a `machine_full` with no
  `reason`, as before. For the next two minutes this Gram passes that machine over as full, as
  it does one whose `usage.room` is `false` while it holds a seat. `pausing` is taken as a `machine_full` with
  a `reason` is. A stopped shared machine takes a worker too: its seat first, then a `start` of its
  name, which starts it again on its disk.
- A provider that keeps something per machine for a worker (which machine may push its branches,
  say) adds `"moves": true` to `sharing`. When a worker is [moved](MACHINES.md#move-a-worker-to-another-machine)
  between two of its machines, its seat on the new one is taken first, with a plain `attach`,
  before anything is made there. Once the thread is switched, the same seat is asked for again
  with where it came from: `attach: { worker, environment?, movedFrom: { name, seat?, branches:
  [{ repository, branch }] } }`. `name` and `seat` are the machine it left and its seat there,
  which the provider gives up in the same call, and `branches` are the branches this Gram gave
  the worker's folders when it made them, each by its repository as `host/owner/name`: this
  Gram's own record, never what a folder has checked out. It is asked again, every two minutes,
  until the provider answers, so a provider must take the same call twice as once. A refusal is
  final: the worker stays on the new machine, and its orchestrator is told that a push from
  there may be refused. A provider that doesn't say `moves` is told nothing of a move. The
  answer's `moved: { branches }` is how many changed hands; `0` with branches named is said to
  the orchestrator as a push that may be refused.
- A provider that also adds `"movesUp": true` is told of a worker moved up from this computer to
  one of its workers' machines, which keeps its one branch (the computer pushed it with the
  person's own git sign-in, so no machine of the provider's made it): once the thread is
  switched, `attach: { worker, environment?, movedUp: { branches: [{ repository, branch, head
  }] } }`, with the one branch this Gram gave the worker's main folder and `head`, the commit its
  remote-tracking branch on this computer was at. None is sent for a branch that was never
  pushed. It is asked again until answered, as `movedFrom` is. Only this computer's Gram says it,
  on the signed-in person's word; a provider that doesn't say `movesUp` is told nothing, and the
  orchestrator is told a push from the new machine may be refused.
- A provider that also adds `"movesUpPullRequests": true` beside `movesUp` takes a pull request's
  branch with its number. Gram sends it only where this computer can't name the branch itself:
  `movedUp: { branches: [{ repository, branch, head, pullRequest }] }`, `pullRequest` a whole
  number above zero. Which pull requests the worker follows decides only when to ask. Before the
  move, Gram's own reads must all hold:
  - github.com, read with this computer's own `gh` sign-in, has that pull request open (a draft
    included), from a branch of the same repository;
  - that branch is the worker's main folder's, and the folder is on it;
  - `head` is the pull request's head commit, and it must be exactly this computer's own branch's.

  The folder's branch may be one an agent chose (a worker started on an existing branch, a
  worktree moved to), so the move's card always asks the person. It opens with the hand-over as
  fixed fields, first so a copy of the card cut short keeps them: the repository, the pull
  request's `#number` and the branch. It shows no pull request title, which anyone who can edit
  the pull request can write, and names the worker by its id, not by its title, which the worker
  sets itself. A branch is named, on the card and in every message, only when its
  name is plain: ASCII letters, digits, `.`, `_`, `-` and `/`, at most 100 characters. A branch
  that isn't is never handed over, on purpose, non-ASCII look-alikes included: the person is told
  to rename it (and open its pull request again from the new name) or to move the worker without
  the hand-over. The move hands over only exactly what that card approved; if any of it changed
  by the time the move starts, nothing is moved, and the refusal says what changed. Where the
  reads differ (commits not pushed yet, or commits on GitHub this computer doesn't have), no
  number is sent, and the move is refused before it starts, saying what to do first.

  Each send checks it all again: that the provider still says `movesUpPullRequests` (its choices
  are kept 30 seconds), and that GitHub and this computer's clone still have the branch at that
  commit. While either, the worker's machine or the provider can't be read, the hand-over is asked
  again later, quietly. Once anything changed, or an hour after the move whatever can be read, it
  fails: the worker and its orchestrator are each told once, in fixed words (the branch, the
  machines, and to move it back to push the branch or push a branch of its own), and the branch is
  never sent without its number. Any other hand-over that fails after the move is told the same
  way; one that fails at the move tells the worker, and its orchestrator reads the move's result. The number proves nothing by itself: the provider is expected to check the
  branch on GitHub's own record before the new machine pushes it. A provider that doesn't say
  `movesUpPullRequests` is never sent one, and a branch sent without one keeps the meaning above.

- `POST /hosts/machines` `{ kind: "worker", owner }` lists the person's worker machines: `{
  machines: [{ name, size?, held?, architecture?, isolation?, environment?, running, mode?,
  cap?, workers, usage? }] }`. `usage` is what the provider measured, each field only where it
  was read: `cpu` (cores in use), `memoryGb`, `cpuRequest`, `cpuLimit`, `memoryRequestGb`,
  `memoryLimitGb`, `diskGb`, `diskSizeGb`, `at` (when it was read), `room` (whether the provider
  would take one more worker there now, by its own rule) and `pressure: { cpu, memory }`, each
  the ISO time since when the machine has been short of it, or `null`. `worker_machines` shows it
  as it is said (`"not measured"` where it is absent, never zero) with `pressure` (`none`, `cpu`,
  `memory` or `both`) and `pressureSince`. The provider alone admits a worker: Gram never takes
  one onto a machine on its figures. An offline machine is listed there only while a live worker
  of the orchestrator is on it, a spawn holds a seat there, or this list says it is running or
  holds seats on it.
- `POST /hosts/resize` carries `worker`, the asking worker's seat: the hold is then that
  worker's, and the provider has the machine hold the largest of its workers' holds.
- `POST /hosts/release` may answer `{ applied: false, code: "occupied", workers }`: workers still
  have seats there, and the machine is kept. Every pass this Gram looks at the seats of each
  machine a worker of its has one on. While any worker there is at work it stands behind every
  open worker's seat, a finished one's too. Once the work of all of them is over it gives the
  seats up (a seat that was nobody's on two looks in a row: a spawn takes its seat a moment
  before its worker exists), so the machine is released only after its last worker is done; when
  one is messaged back to work, each open worker's seat is taken again on the next pass, for the
  orchestrator the machine was asked for. A stopped machine of a hosted server's isn't looked at
  while its workers have work left, since asking would wake a server that sleeps.

A hosted server the desktop is signed in to takes the same as `…/workers` and `…/machines`, with
no `kind` or `owner`.

### Workers' own machines for a desktop orchestrator

The desktop app's orchestrators can have the same machines, from a hosted server the app is signed
in to, when that server offers them (design). The server says
so in its discovery document with `worker_machines_endpoint` and `worker_machine_connect`, both on
its own origin, and the app then asks for the `machines:workers` scope. The desktop's Gram server
asks the app over its parent port, and the app makes each call with the person's DPoP-bound token:
`POST <worker_machines_endpoint>/choices` (its picks, as `/hosts/choices` answers them, and the
models its machines run as `models: [{ agent, id, resolvedId?, label? }]`: a worker on another is
refused before a machine is asked for), `/start` `{ name, title, orchestrator, choices }`,
`/status` `{ name }`, `/release` `{ name, released, reason }` (a `404 { code: "not_found" }`
means the machine was reclaimed there: it is forgotten here; a `503` is asked again after a wait
that doubles; `known: false` is told again next pass) and `/stop` `{ name }` (answered
`{ stopped }`: `false`, or a 404, when it holds no machine of that name). No call names an
owner: the server takes the person from the token, and answers each as `/hosts/*` does (`409` over
the person's total, `409 { code: "name_in_use" }` for a name a reclaimed machine or the person's
hosted worker machine has, which is refused, or `409 { code: "released" }` for a machine still
held as released, which the desktop takes back with `/release` `released: false` and asks once
more; `403` or `404` not allowed).

The desktop asks after each of its offline machines with `/status` every ten minutes, and after
one stopped for an hour or more (by the answer's `since`) twice a day, so a server that sleeps when
unused can. Work that wants a machine asks at once.

The desktop can't be dialled, so the machine's `gram-host` is provisioned for the hosted server's
own origin and dials it at `/host/connect`; the app dials `worker_machine_connect?name=<name>`, and
the server pairs the two only for the machine's owner. Its first frame to the app is
`{"dial":{"headers":{…}}}`, the four `x-gram-host-*` headers the host signed its dial with; every
frame after it is the host's, both ways, unchanged. `/status` answers `{ phase, message?,
publicKey?, platform? }`: once it carries the host's key, the desktop registers the machine itself,
as a worker host that came through that server, and takes its dial only from that server's relay.
A machine that isn't online in five minutes is stopped with `/stop`. A thread on such a machine is
shown as running on the server's machine, by the server's `name` and its optional `logo_uri`: an
image on its own origin, which the app fetches without the sign-in and keeps only when its bytes
are an SVG, PNG, WebP or JPEG of at most 16 KiB, or a `data:` image of the same. Without one the
app draws the first letter of `name`. Release is the same pass as
above, through the app. Its sessions' app tools never go to the server: they are carried over the
host's own connection (`app-tools-tunnel`), to the desktop that placed them.

### A workspace's own machine

A workspace with an environment of its own (`environment`, which the app offers through the web
app's `environments` mount option, [EMBEDDED_WEB_APP.md](EMBEDDED_WEB_APP.md)) runs its
orchestrator, and so its workers, on a machine of its own, started in that environment, instead of
on the person's own. A workspace without one runs on the person's own, as before. The person starts
it, as they start their own:

- opening its orchestrator with that machine not running is refused with a message that begins
  `WORKSPACE_MACHINE_NOT_RUNNING`. The web app then asks `POST /machines/on-demand/start` with
  `{ workspace }`, as the person, waits on `GET /machines/on-demand/status?workspace=…` until it is
  online, and opens the orchestrator again;
- the server asks `POST /hosts/start` with `{ kind: "workspace", owner, name, options: { workspace,
  title, environment, repositories }, proof }`, the proof as for a person's own. `name` is
  `workspace-` and 10 hex characters, one per person and workspace, so a provider should treat a
  second ask for a name it holds as the same machine, woken if it is paused. `environment` is the
  app's own id, as its list gave it: the provider checks the person may use it. A workspace with no
  environment of its own is `404`, and the provider is not asked;
- the provider answers `{ hostKey }`, reports progress with `workspace` beside `owner`, and
  registers the machine on `/machines/provision` under that `name`, with `owner` and
  `onDemand: "thread"`. Online, the orchestrator is placed on it, and its workers with it.

A change of a workspace's environment applies from its machine's next start. Pausing it when idle,
waking it and reclaiming it later are the provider's.

#### Worktree hooks in an environment

Set `GRAM_HOST_WORKTREE_HOOKS=1` in the provisioned host's launch configuration to allow
repository worktree hooks. The host must run as an unprivileged account. Keep the checkout and
hook process inside that environment's filesystem, credential and network rules, and put the
host state on a private executable volume so Gram can stage the approved hook. Gram resolves
the host's login-shell PATH and injects no service or agent credentials into the hook's
environment. The hook runs as the host's account and can access the files available to it.
To set a repository up without a commit to it, put a script in a folder and name the folder in
`GRAM_HOST_WORKTREE_SETUPS` (an absolute path). The script for `https://github.com/Acme/App` is
`<folder>/github.com/acme/app/setup`: lower case, at most 64 KiB, with a shebang. Gram reads it as
each new worktree is set up, so a change applies to the next one, and runs it instead of the
repository's `.gram/setup` and of the automatic install. Replace the file with a rename, so that a
half-written script never runs.
The host can supply
non-secret data as `GRAM_HOOK_PUBLIC_*` variables. The workspace's environment picker grants
access to environments under the provider's existing policy.

The optional preparation interface for a future provider integration in
[`worktree-hooks.ts`](../packages/server/src/host/worktree-hooks.ts) accepts a trusted provider
adapter. The adapter can run the same setup contract under the environment policy during its
build, stop the job and keep portable checkout outputs. It returns a versioned reusable result
after it applies those outputs to a checkout. The host compares the result with the repository,
workspace and checkout identity from its authenticated control plane. It also matches the source
revision, environment and policy revisions, input key and expiry.
The initial input key covers the committed tree and the execution platform. A miss falls back
to execution in the worktree. Setup preparation and artifact storage live with the provider.

## Memory updates on a headless server

A headless server runs memory updates as the desktop app does, from the same Settings: a new
workspace updates when asked and in Auto, and automatic runs, once turned on, wait until enough time
has passed and enough has happened. What differs is where the agent runs:

- **Its session goes on the workspace's orchestrator's machine.** The memory update's folder (its
  snapshot of memory and transcripts, and the candidate it writes) stays in this server's data
  folder, and the agent reaches it only through its app tools (`dream_read`, `dream_write`,
  `dream_check` and the rest), over the machine's MCP endpoint, as every session there reaches its
  tools. Nothing of the workspace's transcripts is copied to the machine's disk; what the agent
  reads passes through its session as any turn does.
- **Claude Code only.** Its memory update has no native tool, no settings and no MCP server but
  Gram's, so it never needs the folder itself. The host opens it in an empty folder made for it
  and removed when it ends (`dream-sessions` in the host's hello; an older host is refused, and
  says to update it). Codex's memory update reads and writes its folder with native tools, so a
  headless server refuses one and asks for a Claude Code model.
- **Whose machine.** The orchestrator's machine's owner may read the workspace, and a memory update
  reads only threads everyone who sees the workspace may (`readableBy`), so nothing reaches a
  machine whose owner couldn't read it. An automatic run is made for that owner, and checks
  its model against the list this server offers them, which may be the one their machine last
  reported. It waits while the orchestrator's machine is off, and never starts it: a machine that
  goes off as the update starts, or before a restarted server sends its prompt, fails the update.
  One asked for by hand waits for a stopped machine as any thread's session there does, except on a
  Claude model family (`sonnet`) while the server has no model list from that machine: that is
  refused, and an exact model or `default` waits. With no orchestrator on a machine yet, a manual start is refused and an automatic one waits, keeping
  its count. So it is where the machine is online and says Claude Code isn't signed in or installed
  there: the refusal, or the status line, says what to do.
- **Signed in as that machine's other sessions.** Where the machine's Claude Code runs on its
  operator's key (`GRAM_HOST_CLAUDE_KEY_AUTH=1` on a provisioned machine), start its host with
  `GRAM_HOST_CLAUDE_KEY_HELPER` too, the command that prints the key, and with
  `ANTHROPIC_BASE_URL` where the model's API is elsewhere. A memory update loads no settings file,
  so it is given those two and nothing else, from the host's own start: what a session writes in
  Claude's settings later doesn't change it. Without the helper it isn't signed in. The command
  goes on Claude Code's command line, which any process there can read, so name where the key is
  and never the key. Such an update that fails says what kind of failure it was, without Claude
  Code's own words.
- **The server needs `/usr/bin/python3`**, as the desktop app does, for the helper that reads and
  writes the memory update's files through directory handles. The control-plane image has it.

## A note for a thread

The platform can give one thread a note, which its agent takes as a turn of its own once the thread is free, as it takes any input the server writes itself. It wakes a thread at rest for something that happened outside it, such as an answer given elsewhere to what the agent was waiting on.

```
POST /embed/v1/thread-notes
{ "threadId": "...", "key": "ask-41:answered", "text": "The approval you asked for was given. Try the action again." }
→ 200 { "delivered": true }
→ 202 { "delivered": false, "queued": true }
```

- A thread with no session has one opened for the note. One that is working takes it after its turn; one waiting on an approval or an answer takes it after that.
- The call waits up to 20 seconds for the agent to take the note, and answers `202` if it hasn't yet. The note goes on waiting.
- `key` names the note. Sent again while it waits, it is not queued twice; sent again after the agent took it, it answers `delivered` and is not sent again. So a caller that sends until it hears `delivered` delivers it once. Neither is kept past the process: a note still waiting when the server stops is lost, and the caller, which never heard `delivered`, sends it to the server that starts.
- The agent reads the text after a line saying it comes from the app the workspace runs in and not from a person in the thread. It grants nothing.
- A note says whose words it carries, for [who wrote in a thread](#who-wrote-in-a-thread), in one of two ways. Without either, another person may have written it.
  - `"people": ["person_ada"]` names every person signed in to the platform whose words or answers are in it, 1 to 100, by the ids the proxy's statements give them. They count as having written in the thread from before the note goes, and aren't shown in it. An app that answers for a person is that person.
  - `"fromOutside": true` says that nobody signed in to the platform wrote any of it.
  - What a note quotes beside that, such as a pull request's title, is text from outside in both.
- `404` for a thread the server doesn't have, `409` when the thread couldn't take it (it ended, or its agent couldn't start), `400` for a body that isn't one. `text` is 1 to 4000 characters.

## Before an idle stop

A deployment that stops this server when nothing has used it for a while asks it first, so that
what an [idle compaction](AGENTS_AND_FEATURES.md#idle-compaction) would have done at its time is done
before the stop, while the threads' prompt caches are still warm.

```
POST /embed/v1/idle-stop
{}
→ 200 { "compacting": 2, "working": 0 }
→ 200 { "compacting": 0, "working": 1 }
→ 200 { "compacting": 0, "working": 0 }
```

- Every idle compaction waiting for its time whose deadline hasn't passed goes now, through the same
  holds: a draft, a typing person, a paused workspace, a held worker or an open question keeps it
  waiting, and such a thread isn't counted. Nothing else changes: no setting, no other thread.
- `compacting` is how many threads are compacting or about to. Ask again before stopping, and stop
  once it is `0`. A compaction whose end the server hasn't seen after ten minutes isn't counted, so a
  stop never waits on one for longer.
- `working` is how many threads something still runs for after their turn: a job, a background shell
  or subagent of the agent's, or a workflow run it watches. Its end is what brings the agent back,
  and a stopped server would cut it off or miss it, so keep the server up while there are any.
  Nothing is compacted meanwhile.
- A thread that waits for a usage limit to reset isn't counted: the scheduler is told the time, as it
  is of a wake.
- No answer doesn't mean that nothing runs: ask again. A server from before `working` leaves it out.
- The compaction is a turn like any other: its status and usage reach the event sink, which a
  deployment that reads activity from them will see.
- It stops nothing itself. Called on a server that will go on running, it only compacts sooner.
- A held compaction keeps its time in the server, and with an
  [outside scheduler](#an-outside-scheduler) its `idle-compact:` timer is taken back: what clears
  the hold starts the server anyway. A stop that doesn't ask first loses nothing either: the
  scheduler starts the server at the compaction's time, and a server that starts plans its
  threads' compactions again from what it stored.

## A person's message for a thread

The platform can write in a thread for a person it signed in, and stop the thread's turn, so that a person's own API or MCP client can do what they would do in the web app without a browser.

```
POST /embed/v1/thread-messages
{ "threadId": "...", "person": { "id": "user-7", "name": "Ada" }, "key": "m-1", "text": "Look at the tests.", "mode": "queue" }
→ 200 { "queued": false }
→ 200 { "queued": true }
→ 200 { "queued": false, "unconfirmed": true }

POST /embed/v1/thread-interrupt
{ "threadId": "...", "person": { "id": "user-7" } }
→ 200 { "interrupted": true }

POST /embed/v1/thread-change
{ "threadId": "...", "person": { "id": "user-7" }, "change": { "archived": true } }
→ 200 { "changed": true }

POST /embed/v1/thread-settings
{ "threadId": "...", "person": { "id": "user-7" }, "revision": 3, "settings": { "model": "opus", "effort": "high", "mode": "plan" } }
→ 200 { "changed": true }

POST /embed/v1/thread-machine
{ "threadId": "...", "person": { "id": "user-7" } }
→ 200 { "state": "starting", "began": true }
→ 200 { "state": "ready" }
```

- The message is the person's own, as one they typed: it is shown as theirs, recorded as their `thread.send` or `thread.steer`, and `person.id` is the id the proxy's statement gives them ([sign-in through a proxy](DOCKER.md#sign-in-through-a-proxy)). The platform decides that the person may write in the thread; the server trusts it to say who they are, as it does for a thread started for someone.
- With `person.name`, the agent reads `[Written by <name>.]` above the message (below where it came from, for a conversation's), so it can tell apart several people a platform writes for as one subject, such as a subject no person signs in as that several members write through. The name is put on one line, with brackets and line breaks taken out, at most 120 characters. The transcript keeps the words as they were written. The name is the platform's to vouch for: it names the writer to the agent and grants nothing. A message that starts with one of the agent's commands (`/compact`) goes without the line, since the agent runs a command only where the message starts with it; one from a conversation keeps the line that says so, and runs nothing.
- `mode` is `queue` (the default: sent now on a thread at rest, else after the running turn, `queued: true`), `steer` (into the running turn, cancelling nothing) or `interrupt` (the turn stops and the agent answers this). A steer the thread can't take now, with no turn running or an agent that can't, is sent as `queue` would send it.
- `unconfirmed: true` on a `steer` or an `interrupt` means the agent hasn't said, within 20 seconds, whether it took the message. Gram goes on with the message by itself and delivers it at most once, so don't send it again under a new `key`. Under the same one it answers what became of it: delivered, queued, still `unconfirmed`, or `409` when the thread could no longer take it or the server restarted before the agent answered. After a restart, look in the thread before sending it again.
- `key` names the message, 1 to 128 letters, digits, `_` or `-`. Sent again, it is the same message and answers what the first answered, so a caller that retries delivers once. Unlike a note's, it is kept with the thread.
- A thread on a machine started for one person is written in and stopped only for that person: anyone else gets `409` with why.
- If the session is still opening, Stop keeps the message that started it in the thread and cancels its delivery. Messages queued behind it go next, just as when Stop interrupts a running turn. A thread waiting out a provider limit stops waiting too, and a turn that meets a limit as it stops ends with the limit as its error. Nothing else resumes the thread on its own after it; the person's next message does.
- `change` takes `title`, `archived` (off the active list and back, for a worker with no pull request only until the sweep removes it, a day after) and `label` (a label's name, `null` for none), at least one, recorded as the person's `thread.change`. An orchestrator isn't archived, nor a thread that is working or waiting on an answer; a copy of a thread moved elsewhere isn't changed.
- `settings` takes `model` (one of the thread's own agent), `effort` and `mode` (one a thread's start may ask for), at least one, recorded as the person's `thread.settings`. The thread's next turn runs on them; a running turn takes them as it does a choice made in the web app. A new model keeps the effort only where it takes it. A model the agent doesn't list, or an effort the model doesn't take, is `409` with why, and nothing changes then. `revision` is a whole number the platform raises with each choice for the thread: one no higher than the last applied answers `changed: false`, so a choice that arrives late never undoes a newer one. The server keeps the last one only while it runs. A server from before this route answers `404` `no such path`: keep the choice until the server is updated.
- `thread-machine` starts the machine a thread works on, for that person's terminal or [open ports](#a-threads-open-ports), and answers at once with how far it is: `starting`, `restoring` while the thread's files are put back, or `ready`. Ask again every few seconds until it is ready: a start nobody asks after for 3 minutes is let go. `began` says that this ask began it, recorded as the person's `thread.machine`. `"start": false` only looks. Whoever may not open a terminal there gets `409` in the same words, and so does a thread whose work isn't on a machine of its own. A server from before this route answers `404` `no such path`.
- `404` for a thread the server doesn't have, `409` when it can't take the message now (it ended, or its agent couldn't start), `400` for a body that isn't one. `text` is 1 to 20,000 characters.
- `conversation` (`{ "id", "label"? }`) says the message came from one of the platform's own conversations: see [Conversations](#conversations).
- `claimConversation` (`true`), with `conversation`, gives that conversation to the addressed thread: see [Conversations](#conversations).
- `attachments` (`[{ "name", "mediaType", "data" }]`, `data` the file's bytes in base64) are files sent with the message, at most 10 and 32 MB together, each at most 20 MB. They are kept in the thread's attachments folder, as a file a person attaches is, and given to the agent the same way: an image as an image the model sees, any other file as one it can read. The platform chooses which kinds of file it sends; the server checks only the count, the sizes and that each is a media type. Each is written only once the caller may write in the thread, inside the key's one delivery, at a path holding its digest: sent again under its key the message names the same files, and other bytes under a used key are another message, refused with `409`. The route takes a body of up to 44 MB.

## Conversations

A platform that brings people's chats, issues or mail threads to Gram names each one with an id of its own and gives it on the messages it sends in. Gram ties the conversation to the thread that answers it, and that thread replies there through the [event sink](DOCKER.md#event-sink).

```
POST /embed/v1/thread-messages
{ "threadId": "...", "person": { "id": "slack:U7" }, "key": "Ev1", "text": "Who is on call?",
  "conversation": { "id": "slack:T1/C2/1700000000.000100", "label": "Slack · #runbooks" } }
```

- **The id** is the platform's, 1 to 200 printable characters with no space, and opaque to Gram. `label` (at most 120 characters) is how a person and the agent read where it is. The transcript shows "From Slack · #runbooks" under the message, and the agent reads a line above it naming the conversation and how to answer it.
- **Who owns it.** The thread the platform first sends a message from it to owns it (`Thread.conversations`), unless another open thread already does: then the message is still delivered, and the agent is told another thread answers there. A thread owns at most 50.
- **Who typed it.** `"typed": true` says that the person named typed the whole `text` themselves, signed in at the platform's own page. Leave it out for anything an agent, an automation or another app wrote or added to: without it the text counts as somebody unknown's, and a thread that holds such words can't use a computer whose person is away. The starts of [a thread](#a-persons-thread-started-in-repositories) and [a workspace](#a-persons-workspace-started-in-repositories) take it too. A `conversation`'s message counts as unknown either way. A server that predates it counts all such text as unknown.
- **Claiming it for a thread.** A platform that moves a conversation to another thread of its own, such as when it replaces the thread that answered it with a new one, says so on the message it sends there: `"claimConversation": true` beside `conversation`. The addressed thread then owns the conversation, from whichever thread owned it, and is told to answer it with `reply`; the move is sent as `conversation.owner`. Only the platform's own message can claim: the flag is a field of `/embed/v1/thread-messages`, never of a `conversation` reference, so nothing an agent, a tool, a mirror or a client sends can set it, and it moves a conversation only into the thread the message is addressed to, which the message must already be allowed to reach. At the cap, a claim needs room from an idle conversation. If none qualifies, the conversation stays where it was. Without the flag, ownership is as above. A server that predates the flag ignores it.
- **What the previous owner sees.** Its transcript keeps the messages it had. The conversation is no longer in its `Thread.conversations`, and its next `reply` there is refused, including one from a turn already under way: a reply is checked against the owner under the same lock a claim takes, so a conversation gets an answer from one thread, never from both. A message the platform still sends it from that conversation reaches it with the line that another thread answers there.
- **Making room.** When an incoming conversation needs a slot in a full thread, Gram releases one conversation. It chooses the first older entry without an activity timestamp in stored order, or the least recently active entry if it has gone at least 30 days without a message to its owner, a reply or a transfer. Those activities timestamp an older entry too, so it is protected for 30 days. The host receives a `conversation.owner` event with no owner. The transcript stays, and a later host message can acquire the conversation again.
- **A reply** is the owner's `reply` tool, naming the conversation. It is sent as `conversation.reply` `{id, conversation, text, files?}` on the event sink, for the platform to post; `id` is the reply's own. A thread that doesn't own the conversation is refused, so text one conversation's people wrote can't make an agent post in another. A thread at `supervised`, by its profile or its workspace, asks the user before each reply, unless the decision hook decided that reply: the conversation is the platform's, so the hook's answer (below) says whether a person approves it, and Gram raises no card of its own. Where the hook is absent or off, the reply asks at `supervised` as before. With no event sink configured, the tool is absent; with hosted features off, it refuses.
- **Asked first.** With a [decision hook](DOCKER.md#decision-hook), every reply is asked about as `conversation.reply` before anything is sent, with `{conversation, text, files?}` as its detail: the platform's rules can let it through, refuse it or have a person approve it.
- **Files with a reply.** `reply`'s `files` names up to 10 files, 25 MB together, in the thread's folder (its checkout, or on Gram's own machine its attachments too): nothing past it is read, whether named by an absolute path, `..` or a link, and a file that may hold credentials is refused. They are read once, before the hook is asked, so what is decided on is what goes out. A reply's `key` names one reply for good: the same call again is that reply, and other text or files under it are refused. Each is named in the event's `files` as `{name, mediaType, size, sha256}`, and kept for 7 days, outside the thread's folder so a worker that closes as it replies leaves them behind. The platform reads each back in its place in `files`:

```
POST /embed/v1/conversation-files
{ "reply": "<the reply's id>", "index": 0 }
→ 200 { "name": "chart.png", "mediaType": "image/png", "size": 48213, "sha256": "…", "data": "<base64>" }
```

`404` when the server keeps no such file, or its bytes no longer match its `sha256`.

- **Handing one on.** An orchestrator hands conversations it owns to a worker it spawns (`spawn_worker`'s `conversations`) and takes one back from its worker (`take_conversation`). A worker's go back to the orchestrator that spawned it when it closes, or to nobody when that orchestrator is gone. Each change is sent as `conversation.owner` `{conversation, owner?}`: send the conversation's next messages to `owner`.
- **What it is not.** Ownership says who may reply, not who may read: the platform chooses which thread a message goes to.

## A spend cap the platform keeps

A platform whose model gateway caps what a thread may spend answers a call past the cap with **HTTP 402 Payment Required**, its reason in the error's message. Claude Code and Codex print a 402's message as it is and don't retry it; a 403 they read as a refused sign-in. Gram reads any 402 from the model API as a spend cap (`isSpendCap`: kind `costGuard`, `httpStatus` 402, not retryable):

- **The thread** says "Spend cap reached", then the platform's own words, with the CLI's wrapping (`API Error: 402`, `unexpected status 402 …, url: …`) taken off. Nothing offers a retry or a sign-in.
- **Where it is raised.** `GRAM_SPEND_CAP_URL` is an http(s) URL with `$threadId` for the thread's id. Given, the error carries it as `action: { label: "Raise cap", url }`, which the transcript, the Work list and the Inbox offer, and the thread puts one `action` item on its Waiting on you, which reaches the platform as an ask like any other (see Waiting on you as asks). A later refusal updates that item rather than adding one, and the thread's next completed turn settles it. One the user settled isn't raised again by a refusal in the same words: their Done or Dismiss wakes the thread once, which carries on where the cap was raised, and otherwise stays stopped and says so.
- **The orchestrator** reads "paused at spend cap" in its ledger and digests, never an error kind and status.
- On the host protocol it is the `costGuard` kind every release already takes, so joined machines of older releases carry it as a spending limit.

## A fresh orchestrator session for a person

The platform can start a workspace's orchestrator on a fresh session for a person it signed in, as Fresh session does in the web app ([a fresh orchestrator session](AGENTS_AND_FEATURES.md#a-fresh-orchestrator-session)).

```
POST /embed/v1/thread-fresh-session
{ "threadId": "...", "person": { "id": "user-7", "name": "Ada" }, "checkpoint": true }
→ 200 { "started": true }
```

- `threadId` is the orchestrator's thread. `checkpoint` (default `true`) has it save to memory first; `false` is a hard cut: its running turn stops as Stop does and the fresh session starts at once. The answer comes once the handoff is under way, not once it is done.
- It is recorded as the person's `orchestrator.handoff`, and a thread on a machine started for one person is reached only for that person.
- `404` for a thread the server doesn't have; `409` for one that isn't its workspace's orchestrator or can't take a fresh session now (another handoff running, parked, ended); `400` for a body that isn't one.

## A workspace's settings, routines and features for a person

The platform can read and change how the server's workspaces work for a person it signed in, as they would in the web app: the settings of the orchestrator's charter, routines, features and held briefs.

```
POST /embed/v1/workspace-controls
{ "person": { "id": "user-7", "name": "Ada" }, "workspaceId": "...",
  "control": { "action": "routine.save", "routine": { "name": "Triage", "brief": "...", "schedule": { "every": "day", "at": "09:00" } } } }
→ 200 { "workspaces": [{ "id", "name", "projects", "environment", "paused", "settings", "routines", "features", "heldBriefs" }] }
```

- `workspaceId` is a workspace's id, or its orchestrator's thread's. Without `control` it changes nothing and answers with every workspace the person may see, or the one named. With one, `workspaceId` may be left out only where there is a single workspace, and the answer is that workspace as it now stands.
- `settings.change` takes `changes`: charter fields as the charter has them, `null` taking one away. `routines` has actions of its own, and `heavyStepsSet` is Gram's to write.
- `settings.change` also takes `was`: how the settings stood when the person changed them, `null` for one not set. It is refused where they no longer stand so.
- `workspace.change` takes any of `name`, `addRepositories` (up to 8, `owner/name` or a git URL) and `removeProjects` (ids from `projects`). The home repository stays.
- `routine.save` takes `routine`: a new one, or the fields to change on the one its `id` or name finds. A `schedule` replaces an `on` and the other way round; `off` is `true` or `false`. `routine.remove` and `routine.run` name one by id or name.
- `pause` takes `paused`, for the workspace or one `feature`. `feature.stage` (`stage`, `note`), `feature.group` (`group`, none to take it out), `feature.rename` (`to`) and `feature.archive` name a `feature`; `brief.release` names a held brief's `id`.
- Each change is recorded as the person's `workspace.<action>`. A workspace only another person may see isn't there for this one, one it may only read (`Thread.readers`) isn't changed (`409`), and one whose orchestrator works on another person's machine isn't changed.
- `404` for no such workspace; `409`, with the reason, for a change it can't take now, one that moved under it, or a setting that isn't valid; `400` for a body that isn't one. Whether the person may is the platform's to decide first.

## Whose a workspace is, and the shared project it is part of

The platform says whose a workspace is, and may make it part of a shared project: several people's workspaces over the same repositories, whose keepers hold what each one's charter may say. This route is the only way either is set.

```
POST /embed/v1/workspace-shared
{ "workspaceId": "...", "owner": "user-7",
  "shared": { "id": "sp-1", "name": "Atlas", "version": 3,
    "limits": { "autonomy": "publish", "connectors": { "allow": ["github"] } },
    "defaults": { "watchDefaultBranch": true }, "footer": "Name the issue in the pull request." } }
→ 200 { "workspaceId": "...", "applied": 3, "narrowed": ["autonomy"] }
```

- Only the `owner`, their agents and the server's own work change the workspace (settings, routines, features, pause) or write to its threads. Everyone else reads what they read before and is refused with `409`, or by the RPC. This holds with no orchestrator open too. An agent on a machine of no one's changes its own workspace and no other owned one, and reaches none of the owner's machines. `POST /embed/v1/thread-interrupt` still stops a thread for whoever the platform lets. A workspace no owner was set on is anyone's, as before.
- `limits` are charter fields at their widest. The charter is narrowed to them at once, running work or not, and `narrowed` names what had to change; a later change past one is refused, whoever makes it, naming the shared project. So is a worker's mode picked past `workerMode`. A browser list never gains an entry its owner didn't allow: with none in common it becomes `none.invalid`, which lets in nothing.
- `defaults` are charter fields too. One applies where the charter has none, has what a new workspace starts with, or still has the shared default before it. What the owner changed stays.
- `footer` goes into every worker's brief before the workspace's own, under a line saying the shared project's keepers wrote it and not the user, each line quoted with `> `. The orchestrator is told it is part of the shared project.
- The same body again changes nothing. A `version` older than the one held is ignored, and `applied` is the one held. `"shared": null` makes the workspace an ordinary one again, with its owner and its charter as they stand; `applied` is then `null`.
- `404` for no such workspace; `400` for a body that isn't one, such as an unknown field or a limit no charter could say.
- A workspace's description (`workspace.described`, `workspace-controls`) carries `owner` and `shared`.

## A thread's open ports

A person's own app can reach a dev server a thread runs on its joined machine, such as to open it on
their computer's localhost. Both paths are a member's, with their signed statement:

- `GET /threads/ports?thread=<id>` answers `{ports: [{port, command}]}`: what listens on port 1024
  or above and works in one of the thread's folders there, or was started by something that does.
  The machine's host, the agents it starts and whatever started the host are never listed, nor is a
  port where something else answers on loopback. A server in a container the thread started isn't
  found. `command` is the program, without its options.
- `GET /threads/ports/connect?thread=<id>&port=<port>`, a WebSocket, is one TCP connection to a port
  the first lists; any other port is refused. Binary messages carry its bytes both ways. The text
  message `end` says that a side has no more to send. Each side says how many bytes it has passed on
  in all with `took <n>`, at least every 256 KiB, and neither sends more than 1 MiB beyond what the
  other took. It closes with `1000` when the port's side ended, `1011` when the port didn't answer or
  broke off, and `1008` when the caller didn't keep to this.

Both are refused where a terminal on the thread would be: to a viewer, on another person's machine,
on a thread the person may not see, and on a machine that also holds one. The first connection of a
person to a port is in the record (`thread.ports.connect`), and again after 15 minutes. A connection
ends 15 minutes after it opened, as the app's own does, so a proxy that ends a sign-in needn't close
it. It ends at once when a private thread the person may not see is placed on the machine. The machine's host names `loopback-tunnels` and `open-ports`; an older one is answered `409`.

While a person sends something over such a connection to a machine the host provider started, the
server asks `POST <GRAM_HOST_PROVIDER_URL>/hosts/use` with `{ name }`, at most every two minutes for a
machine, so that the provider doesn't stop it as idle. An open connection and what the port sends are no
use, nor are HTTP requests a page left open makes by itself: only one that opens a page, or a `POST`,
`PUT`, `PATCH` or `DELETE`, is, and a WebSocket never. Any answer is let be, a `404` quietly.

A deployment that opens these ports in a browser, on an address of its own for each, says where with
`GRAM_THREAD_PORT_URL`: an http(s) URL with `$port` for the port and `$threadHex` for the thread's
id without its dashes. Each thread on a machine is then told its own address as its session opens,
so its agent can give a person the link. The deployment decides who gets in there, and asks the
paths above as that person.

## A person's thread started in repositories

The platform can start a thread for a person it signed in, in one or more repositories, as New task would start one: a new worktree in the first repository, where the session opens, one on the same branch in each other, and the person's first message. Every repository is otherwise equal: each one's own rules go into the session ([a workplace of repositories](THREAD_PROFILES.md#a-workplace-of-repositories)).

```
POST /embed/v1/thread-starts
{ "person": { "id": "user-7", "name": "Ada" }, "key": "s-1",
  "repositories": ["acme/api", "https://github.com/acme/web"], "text": "Rename the endpoint in both.",
  "title": "Rename the endpoint", "branch": "rename-endpoint", "model": { "agent": "claude", "model": "opus" },
  "mode": "bypassPermissions" }
→ 200 { "threadId": "...", "created": true, "branch": "rename-endpoint" }
```

- `repositories` names 1 to 8 repositories as `owner/name` or a git URL, the one the thread works in first. Each is cloned as `projects.clone` clones it, or taken as it is when it is already there; a server that runs no work itself files it as an origin that the machine clones.
- The thread is placed as one the person started: on their own machine where machines are started for one person. With none of theirs running, it is refused with `409` and why.
- `branch` defaults to `thread/<the thread id's first 8 characters>`; `title` to one made from the message; `model` to the saved default; `mode` to the saved default permission mode. `mode` is one New task offers: `default`, `acceptEdits`, `plan`, `auto` or `bypassPermissions`.
- `branch` may be `{ "existing": "fix/totals" }`: a branch the first repository's `origin` has, to go on with from its commit there. Another repository goes on with its own of that name, or gets a new one. It is refused with `409` where it is a repository's default branch, isn't at the first one's `origin`, or has commits here that `origin` lacks.
- `key` names the start. Sent again, it answers the thread it made, with `created: false`, and makes nothing. Sent again while the first is still starting, it waits for that one's answer. A start goes on when its caller stops waiting.
- `attachments` are the first message's files, as [a message](#a-persons-message-for-a-thread) carries them. The answer says how many the thread has in `attached`. Without it the thread was started without them, as by a server that predates them: send them as a message.
- The thread is recorded as made by the person (`thread.create`). A repository that can't give it a worktree makes nothing: `409` with why. `400` for a body that isn't one.

## A thread branched, or taken back, at a message

The platform can branch a thread for a person, or take it back, at any of its messages. An agent's message is the last one kept. A person's message is left out with everything after it. The very first message is a point too: nothing is kept.

```
POST /embed/v1/thread-branches
{ "person": { "id": "user-7", "name": "Ada" }, "key": "b-1", "threadId": "...", "messageId": "...",
  "text": "Try it with a queue instead.", "typed": true, "title": "With a queue",
  "model": { "agent": "claude", "model": "opus" }, "mode": "acceptEdits" }
→ 200 { "threadId": "...", "created": true, "branch": "thread/1a2b3c4d", "conversation": "kept", "files": "point" }

POST /embed/v1/thread-rewinds
{ "person": { "id": "user-7", "name": "Ada" }, "threadId": "...", "messageId": "...", "files": true }
→ 200 { "rewound": true, "conversation": "kept", "files": "point" }
```

- `conversation` is `kept` where the agent's own session goes on from that point, and `retold` where a new one is told the turns up to it: the message has no id of the agent's, is from before a new session, or another agent was asked for. Nothing after the point is told. A kept session that turns out to be gone when it is opened is retold too.
- A branch needs only that the person may read the thread and use its machine. It is a thread of their own on the same machine, with a worktree on one new branch in each of the thread's repositories, and as private as the thread is. Without `messageId` it takes the whole conversation; while the thread is at work, up to the running turn. `text`, `typed` and `attachments` are its first message, as [a message](#a-persons-message-for-a-thread) carries them; without `text` it waits. `model` and `mode` default to the thread's. `key` works as [a start's](#a-persons-thread-started-in-repositories) does.
- A branch's `files` are `point` where every repository's files were saved at that turn's start or end, and otherwise `latest`: the last commit of the thread's branch. It is `latest` too for a point inside a turn (the person wrote while the agent worked), and where the saved files leave out a repository inside the folder that has no commit yet.
- A rewind needs that the person may write in the thread. With `files` true every repository's files go back too (`point`), or it is refused before anything changes: where they weren't saved, for a point inside a turn, where another open thread uses the folder or it is the repository's main one, where a file git ignores would be lost, and where a repository inside the folder is at another commit. With false they are `untouched`. Commits stay as they are, and files that git ignores are left alone. Messages that waited to be sent, and a wait for a usage limit, go with the rewind. The messages after the point are gone from the thread, and the [event sink](DOCKER.md#event-sink) names them in `messages.removed`.
- Files are saved around each turn by the machine the thread runs on, whose host names `checkpoints`; an older one saves none. A turn waits at most three seconds for it to begin, and never at its end; where saving takes longer, the turn has none. A thread's newest 200 turns are kept, until it closes.
- `409` says why in words: an orchestrator's thread, an agent's run, one that was moved away or is closing, a message the thread is still at work on, and for a rewind a thread that is at work, archived or waiting on an answer, or that went on meanwhile. `404` for a thread the person may not read, `400` for a body that isn't one. Both are recorded as the person's (`thread.branch` with `thread.create`, and `thread.rewind`).

## A person's workspace started in repositories

The platform can start a workspace for a person it signed in, as New workspace would: its repositories, and its orchestrator opened and, where one is given, sent the person's first message.

```
POST /embed/v1/workspace-starts
{ "person": { "id": "user-7", "name": "Ada" }, "key": "p-1",
  "repositories": ["acme/api", "https://github.com/acme/web"], "text": "Plan the new endpoint.",
  "name": "Payments", "autonomy": "supervised", "model": { "agent": "claude", "model": "opus" },
  "workerModel": { "agent": "claude", "model": "sonnet" }, "discover": true }
→ 200 { "workspaceId": "...", "threadId": "...", "name": "Payments", "autonomy": "supervised", "created": true }
```

- `repositories` are named and found as [a thread's start](#a-persons-thread-started-in-repositories) finds them; the first is the home project.
- `name` defaults to the home repository's; one that is taken is numbered. `autonomy` (`supervised`, `publish` or `full`) and `model`, the orchestrator's, default to a new workspace's, as does every other setting. The answer says what the name and autonomy are.
- `workerModel` is what its workers run on unless the orchestrator is told otherwise, beside the ones a new workspace may use.
- `environment` gives the workspace a machine of its own in that environment. While it isn't online the answer is `409` with `machine` (`workspace`, `name`) to start, and nothing is made: send the same start again once it is. Send these to `POST /embed/v1/workspace-environment-starts`, which takes the same body and answers the same: a server too old to know `environment` answers it with `404`, where `workspace-starts` would leave the environment out.
- `discover` also asks the orchestrator to survey the repositories, as New workspace's "Read the repositories first" does, once. When that alone may not have reached it, the answer says why in `undiscovered`.
- `attachments` are the message's files, as for a thread's start, with the same `attached` in the answer. They need a `text`.
- `key` names the start. Sent again, it answers the workspace it made, with `created: false`, and sends no message twice. Sent again while the first is still starting, it waits for that one's answer. A start goes on when its caller stops waiting.
- The start is recorded as the person's (`workspace.start`). A workspace whose orchestrator can't open is taken away again: `409` with why. When only the message failed, or may or may not have arrived, the answer is `200` with why in `unsent`: read the thread, then send it as [a message](#a-persons-message-for-a-thread), since the start sent again answers the same. `400` for a body that isn't one.

## A thread moved here from another Gram

The platform can bring in a thread that a person moved here from another Gram, such as their own
laptop's, as a bundle that Gram exported (`POST /threads/export`, moving a thread).

```
POST /embed/v1/thread-imports
{ "person": { "id": "user-7", "name": "Ada" }, "bundle": { ...ThreadBundle }, "from": "Ada's laptop" }
→ 200 { "threadId": "...", "notes": ["Its uncommitted edits are back as uncommitted files."] }
```

- The thread is placed as one the person started: on their own machine where machines are started for one person, and refused with `409` while none of theirs runs. A server that runs work itself clones the repository here instead.
- Its folder is made from the bundle's repository, its edits read only from the ref and the commit the bundle names (the machine's host needs `wip-restore-ref`). A branch that moved since, or a ref that isn't there, makes nothing.
- A bundle is untrusted input: an id Gram doesn't make, a thread or turn already here, or a newer bundle format is refused before anything is written. The mode, the model's profile, effort and speed are this server's. The thread keeps its id and is recorded as brought in by the person (`thread.import`).
- The same move sent again, as when the first answer was lost, answers the thread it made: same thread, same Gram, the same person, still here. Anything else already here is refused.
- The body may be up to 32 MiB. `notes` says what to tell the person. Then the platform asks the other Gram to settle its copy (`POST /threads/settle`).
- A thread that moved from here before comes back onto its read-only copy here, rather than being refused as already here, when the copy is the person's to read. On their machine its folder is a new one; its branch stays in the earlier folder when that one still holds it, and the new folder then works on a detached HEAD, which `notes` says.

### Bringing a thread back

The platform can take a thread back to a Gram of the person's: it asks for the bundle, gives it to
that Gram (`POST /threads/import`), and, once that Gram answers, asks this server to settle.

```
POST /embed/v1/thread-exports
{ "person": { "id": "user-7", "name": "Ada" }, "threadId": "..." }
→ 200 { "bundle": { ...ThreadBundle } }

POST /embed/v1/thread-settles
{ "person": { "id": "user-7", "name": "Ada" }, "threadId": "...", "exportedAt": 1763495000000, "to": "Ada's laptop" }
→ 200 { "settled": true }
```

- Either is `404` for a thread the person doesn't reach: on someone else's machine, or readable by someone else.
- An export is refused with `409` mid-turn, for a thread of a workspace, and for one that moved already. A thread on the person's machine has its edits kept and pushed by that machine (`host.stop.keep`); nothing else changes.
- A settle names the export's `exportedAt`: a thread that carried on since stays as it is, with `409`. Settled, the thread here is a read-only copy saying where it went.
- Whether a person may take work away is the platform's to decide before it asks. Both are recorded as the person's (`thread.export`, `thread.settle`).
- Only that person brings the copy back here later: a move in of a settled copy is refused for anyone else.
- On the Gram it went to, the import names the server it came from (`server`), and the thread says its copy there is still open until that Gram hears the settle went through (`POST /threads/settled-there`). Until then it offers to make the copy there read-only.

### Deleting a thread

A closed thread is kept so that it can be reopened. When the platform must be rid of a thread and
of what was said in it, it asks for that:

```
POST /embed/v1/thread-deletes
{ "threadId": "..." }
→ 200 { "deleted": true }
```

- The thread's session is stopped and the thread closed, whatever it was doing. Its messages, turns, queue, requests, side chats and attachments go, live and closed, and nobody can reopen it.
- What the event sink's outbox still holds of it goes too: each of its events keeps its number and reads as `thread.removed`, so the receiver's sequence has no gap, but for `usage` and `sideChat.usage`, which carry no words. Nothing more is recorded of it, so the platform may delete its own copy once this has answered, and should drop what a batch already on its way still says.
- It is the platform's own act, on no person's behalf, and whether it may is the platform's to decide. Asked again, and for a thread this server doesn't have, it answers the same. Anything else than `200` means that something may be left: ask again. A server that predates it answers `404` with `no such path`.
- What it doesn't reach: files the agent wrote in its checkout or elsewhere, the platform's object store past the delete Gram asks of it when a thread closes, a reply's files, which go within 7 days, the record of who did what (`actor_events`), which holds no message, and copies made of the database before.

### Who wrote in a thread

A platform that lets a thread's agent do more while only its own person has written there asks this
right before it does:

```
POST /embed/v1/thread-writers
{ "person": "user-7", "threadId": "..." }
{ "person": "user-7", "machineId": "...", "startedAt": 1798333754609 }
→ 200 { "othersWrote": false }
→ 200 { "othersWrote": true, "why": "wrote" }
→ 200 { "othersWrote": true, "why": "untold" }
```

- `othersWrote` is `true` when a signed-in person other than `person` wrote in the thread, answered or changed something in it, or did so in a thread that sent it words. It is also `true` whenever that can't be told: a thread the server doesn't have, one moved here or from before this was kept, a record it can't read, and text the platform passed on without saying that the person typed it (`typed`).
- `why` tells those apart, so that a person can be told: somebody `wrote`, or it is `untold`.
- **Text from outside doesn't count:** a comment, review or issue on GitHub, what an event routine saw, and a message from a [conversation](#conversations), unless its writer typed it at the platform (`typed`).
- `machineId` asks it of every thread placed on a machine, archived and closed ones too, for a caller that can't tell which of them asks. It is `true` for a machine no thread is placed on, and while any thread's record here can't be read. The server keeps its 20 last closed threads. While all 20 were closed since `startedAt`, one more may be forgotten, so it is `true` then too. A thread that has moved off the machine isn't counted. `startedAt` (epoch ms, optional) is the platform's own record of when the machine last started with nothing running: threads closed before it are left out, since nothing of theirs can run there any more. Leave it out where that isn't certain.
- Never counted, since the agent fetched it: files, web pages, command output, other threads it looks up, memory, skills and settings, and the charter and routines a new orchestrator starts with, even where somebody else wrote them.
- `person` is compared exactly with the id the proxy's statement and the platform's own calls gave each writer, so another id for the same person answers `true`. Don't ask it of a subject several people write as.
- `400` for a body that isn't one. A server that predates it answers `404`: take that, and no answer, as `true`.
- It is this server's word, not proof. Use it to hold an agent back, never as the only thing that lets it do something.

## What a card asks

A card waits as an ask: `ask.opened` `{id, kind, title, shown, …}`, answered with `POST /asks/answer`. A receiver can show one and take its answer away from the thread, with nothing guessed:

- **An approval** has `toolName` and `input`, everything the call would be made with. `input` comes whole or not at all: `inputLeftOut: "too_long"` says it was over 50,000 characters, or that `warning`, or the words of a connector's own prompt, are cut. With neither, the server doesn't know what the call would do. A shell command is also in `command`, with the agent's own words in `description`, why it asks in `reason`, and what Gram warns of in `warning`. `allowWithheld` says why nobody can allow it from a card; a no is still taken. Hidden characters are shown as their codes. Offer a yes only to what you showed whole.
- **A question** has `questions`, every one asked at once, and `formMessage`, what the form says above them. The answer names each by its text. One too large to send whole comes without them.
- **A plan** has `plan`, and `planTruncated` when it is cut.
- `answerWithheld` says why this route takes no answer at all.

A question, a plan and an approval that only holds one call are kept across a restart of a server with its event sink on: `sink.started` lists them in `openAsks` under the same `shown`. Their agent is gone, so the answer is kept, and told to the thread's next session, which it starts. A yes lets that exact call through once, within 24 hours. When the thread starts another turn before the answer, the cards are withdrawn. A card whose answer means nothing once its agent is gone, or that stands for one call as it was that moment (a form a page is about to send), is withdrawn at the restart. The same holds when a turn that waits for an answer loses its machine, or its machine is stopped: a thread whose open cards would all be kept rests with them, and the answer starts it again.

## An approval on a person's own computer

An approval that only a person's own computer can allow is raised while that computer asks them: `POST /asks/answer` takes that person's no and refuses a yes. Its `ask.opened` names them in `assignees`, and has `device`: `{requestId, place, machine, name?, target?, folder?}`. `name` is what that computer calls itself, for a person with several. `place` says that the computer's app draws the ask itself where your page keeps a place for it (`DeviceAskPlace`, [Embedded web app](EMBEDDED_WEB_APP.md)). `target` is the command, path or apps as this server has them. They are not in `command`, so a receiver that doesn't know `device` never offers a yes to them.

`POST /asks/answer` also takes `deviceGrant`, the note a desktop app signed for an answer given on that computer. It is read where the answer goes to an orchestrator as the person's message, and checked as a typed message's is.

## Settings supplied from outside

The deployment can set some of the settings for this server. A supplied setting reads as supplied to everything inside, and nothing inside can change it: the Settings page, a paired phone and an agent's `settings_propose` are each refused, with a message that says the service that runs this Gram set it.

A signed-in person may decline but never approve a card whose change is the deployment's: an agent's `settings_propose` of app settings, its `mcp_server_propose`, or its `report_issue`, which files as the server's own GitHub account. `POST /asks/answer` refuses that approval with `409`, as `settings.set`, `connectors.add` and `issues.file` are refused to them directly; the card stays up. On a server started with both `GRAM_EMBEDDING=1` and `GRAM_HEADLESS=1`, agents aren't given `mcp_server_propose`, `report_issue`, `search_issues` or `read_app_logs` at all, and a proposal of app settings is refused before any card.

```
PUT /embed/v1/settings
{ "settings": { "logLevel": "info", "updates": { "channel": "stable" } } }
→ { "supplied": ["logLevel", "updates.channel"] }

GET /embed/v1/settings
→ { "settings": { "logLevel": "info", "updates": { "channel": "stable" } } }
```

- The body is a settings patch, the shape the app's own saves have: a section's fields, or a top-level key. `null` for an optional field keeps it cleared.
- Each `PUT` replaces everything supplied before. `{ "settings": {} }` supplies nothing, and `GET` then answers `null`.
- The answer lists what was taken. A setting this build doesn't know is left out of it rather than refused, so a deployment can tell which of its settings are in force.
- What is supplied is kept in the server's database and holds through a restart. It is applied only while the hosted features are on.
- A setting that is no longer supplied keeps the value it last had, and can be changed inside again; a person with their own value of it (below) has theirs back.
- `hosting.enabled` (until November 2026 `experimental.embedding`) can't be supplied: it is what turns this on (`GRAM_EMBEDDING`).
- Every other setting can be supplied, the default permission mode, the terminal's shell and the editor command among them. Whoever holds `GRAM_EMBED_TOKEN` configures this server as its owner would, and the person using it can't undo that: give the token only to the service that is meant to.

The Settings page doesn't yet mark a supplied setting: a change to one fails with the message above.

### A person's own settings

Most settings are one value for the server. A few are a person's own view of the app, named one by one in the contract (`PERSONAL_SETTINGS` in `packages/contracts/src/settings.ts`); today that is `layout.grid`, the pane grid and its focused pane. How the app looks and sits in a window (`VIEW_SETTINGS` beside it: the transcript's text size and width, the fonts, the key that sends, the side panels' width and place, focus mode, and the overview sidebar and its sections) is also each signed-in person's own.

- The server keeps one value of each per person (`person_settings`). The person is whoever the fronting proxy signed in (`sub`), or the one local person where nobody signs in that way, which is the desktop app: there nothing differs from before, and the grid it had saved is that person's.
- `settings.get` answers the shared settings with the caller's own laid over them. One of `PERSONAL_SETTINGS` is read from the person's own rows only: someone who has saved none has none, whatever the shared row once held.
- One of `VIEW_SETTINGS` reads as the server's value until the person saves their own. Clearing it (`null`) gives that person the app's default, not the server's value. Where nobody signs in through a proxy these are ordinary shared settings.
- `settings.set` writes the personal part of a patch for the caller and the rest for everyone. A change to a personal setting sends `settings.changed` to that signed-in person's connections and to nobody else's; the panels' width and place, focus mode and the overview are saved without it, and an app mounted in front of Gram leaves them as each open window has them, so opening a panel in one doesn't move another's.
- Keyboard shortcuts are each signed-in person's own as well: `keybindings.get` answers the server's `keybindings.json` until they save theirs with `keybindings.set`, a viewer included, and the file is never written for them. Their other windows get `keybindings.changed`; a change to the file reaches only people with none of their own. Saving takes the whole set, and Reset all gives the app's defaults, not the file's.
- A viewer may send a patch of personal settings only. One that names anything shared is refused whole.
- A supplied setting wins over a person's own as over the shared value, and a change to it is refused the same way.

### A person's own Waiting on you

With sign-in through a fronting proxy, an item of Waiting on you names the person it waits on (`person` on the item, and on its `wait_items` row), where the server knew one when it was added:

- one the agent adds (`wait_on_user`) waits on whoever typed the thread's latest message;
- one a person adds from a message waits on that person;
- an item added when no signed-in person had written in the thread (a worker an orchestrator started, a thread only a wake has written to), and every item from before items named anyone, waits on anyone.

An item keeps who it waits on when it is updated, kept, resolved or reopened.

- A signed-in person is sent, and `thread.listWaits` answers them, their own items and the ones for anyone: in `threads.snapshot`, in `thread.waits` and in what the helper resolved lately. So the tray, the sidebar count and the Work list hold nobody else's.
- The chip an item draws in the transcript is the thread's, and everyone who reads the thread sees it, but only the person an item waits on (or anyone, for an item for anyone) may settle it: `thread.resolveWait` and a Done through `asks/answer` refuse another's item as not found.
- The agent's side is the thread's: `list_waits`, the note it gets with the next message and the limit of open items count every item, whoever each waits on.
- Where nobody signs in that way, which is the desktop app, no item names a person and nothing differs from before.

### How an item ends

An item of Waiting on you ends one of three ways, recorded on the item as `ending` (absent is `done`, as on every item resolved before endings were):

- **done**, by the user's Done (`thread.resolveWait`), or by the agent's `resolve_wait`;
- **dismissed**, by the user's Dismiss: `thread.resolveWait` with `dismiss: true` and an optional `note`, for an item that no longer makes sense and wasn't done;
- **withdrawn**, by the thread that added it (`resolve_wait` with `ending: "withdrawn"`) or by its workspace's orchestrator, which passes the item's `threadId` and is named in `resolverThread`.

An agent's `review` or `action` that links to a pull request on github.com also ends with it, without anyone's Done (`resolvedBy: "gram"`): `done` once it is merged, `withdrawn` once it is closed. Only one that was seen open while the item waited ends it, `keepAfterMerge` on the item keeps it, and one a person opens again afterwards stays theirs. A plain thread is told at once, an orchestrator in its next digest, a worker with its next message.

The `data-wait` chip keeps `state: "done"` for all three and adds `ending` for the other two, so a client that knows only `done` still draws it as resolved. The thread that added the item hears which with its next message, as it hears of Done. A person's Done or Dismiss (by `thread.resolveWait` or `asks/answer`) of an item the thread raised doesn't wait for that message: once `WAIT_RESOLVE_UNDO_MS` has passed with no Undo, Gram sends the thread a message of its own, which carries the news as its note and waits behind a running turn, a card, a limit wait or a paused workspace. Whether it goes is decided when the thread can take it: if an Undo, another message that carried the note, `list_waits` or an archive has ended the news by then, nothing is sent. An orchestrator, a thread whose last turn someone stopped (until a later turn starts, across a restart too), an item the user added themselves, what a thread or its orchestrator resolves, and news more than a day overdue get none; the thread hears of those with its next message. An orchestrator's digest lists what the user dismissed, and what a worker withdrew itself, apart from what they marked done. `list_waits` answers a resolved item's `state` as its ending.

`resolve_wait` with `ending: "deleted"` takes an item off every list: it is resolved as withdrawn if it was open, so its chip reads withdrawn, and kept only as the record of what it was, with `deletedAt` and a `deleted` entry in its `history`. `thread.listWaits`, the tray, the counts and the digest leave it out; `list_waits` with `state: "deleted"` reads it. Nothing is removed from `wait_items`.

### Waiting on you as asks

With the event sink on ([DOCKER.md](DOCKER.md#event-sink)), each open item of Waiting on you is
an ask, as cards and questions are, so a receiver can list it with them. Only what the item says
goes: never the thread's messages.

- `ask.opened` `{id, kind: "wait", wait, shown, title, body?, copy?, link?, assignees?}`. `id` is
  `wt:<threadId>:<itemId>`, the same until the item ends. An item opened again after that (Undo)
  waits as an ask of its own, `wt:<threadId>:<itemId>.<n>` the `n`th time, so a receiver never opens
  a settled ask again; `follows` names the settled one, and `undoneBy` the person who took their
  Done back through it. `wait` is what the person is
  to do: `decision`, `review`, `action` or `draft`. `shown` is the item's card key, `r<revision>`:
  an edit in place opens the ask again under the same `id` with the new key and what the item says
  now. `copy` is the exact text the item's Copy copies, where it has one (a draft's message);
  `link` the http(s) link it opens. `assignees` is `[{kind: "person", id}]`, the person it waits
  on, where the server knew one (see [A person's own Waiting on you](#a-persons-own-waiting-on-you)).
- `ask.resolved` `{id, how, ending, answeredBy?, proof?}` once the item no longer waits, however
  that came about: the user's Done or Dismiss, the agent's `resolve_wait`, the helper's, its
  orchestrator's, a deletion, or its thread removed. `ending` is how it ended (`done`, `dismissed`,
  `withdrawn`), and `how` is the same, except `answered` for a person's Done given through
  `asks/answer`, which carries who (`answeredBy`) and the request's `proof` as any answer does.
- `sink.started`'s `openAsks` lists every item still open, with its `shown`, followed by its
  `ask.opened`: a restart keeps items.
- `POST /asks/answer` with `{threadId, requestId: "wt:…", shown, answer: {kind: "wait", ending:
  "done"}}` marks the item done as the signed-in person's own Done, as the tray's would. `shown`
  is required, and an item revised since is refused (409), as is one no longer open. A Done to any
  other ask is refused (400). The answer's `undoMs` is how long that person may take it back, with the
  same body and `ending: "undone"`; a server that can't be asked to leaves it out. Later, from anyone
  else, or once the item changed, that is refused (409). Both are recorded as the person's
  `thread.respond`, under the same `requestId`.

### A desktop's asks for a hosted server

A desktop app signed in to a hosted server that names `asks_endpoint` in its discovery can send
that server what waits on the person here, for its inbox. Nothing is sent until the person allows
it: in Settings → Machines → Hosted servers they choose one of their workspaces there and which of
this computer's workspaces it takes from, and confirm in a dialog the app's main process draws.
The choice is kept in the device's signed settings, by main, never by the server.

- **Only where allowed.** Each allowed target (`AsksTarget`: the server, its workspace, the sign-in,
  the local workspaces) has a sink of its own, which reads only those local workspaces' threads,
  cards, waits and questions (`storeOfWorkspaces`, `desktop-sink.ts`), from an outbox of its own
  (`desktop-asks-<key>.db`, keyed by all four). What one target queued never goes to another; a
  target that is stopped, signed out or changed is stopped at once and its outbox deleted.
- **Only what an ask is.** `ask.opened` keeps an opaque id, its kind, a wait's kind, its card key
  and one of five fixed labels ("Approval waiting", "Question waiting", "Review waiting", "Plan
  waiting", "Action waiting", `desktopAskTitle`); `ask.resolved` the id and how it ended;
  `sink.started` the ids open. Every ask id leaves as `d-` and an HMAC of the local id under this
  computer's key and the target (`opaqueIds`), so no id Gram or an agent chose leaves; nothing
  comes back by it, as a desktop's asks are answered here. An ask's own title and text, a tool's or
  server's name, the thread's title, a draft, a link, a command, a tool's input, choices, a plan,
  who answered and the proof stay here, as do threads and messages (`minimalAsks`). Main sends only
  those labels and token ids (`isDesktopAskTitle`, `minimalAskBatch`).
- **Bound to the sign-in.** What the person allowed holds for the account it was allowed under
  (`machineMark`); signing in to the server again, as anyone, clears it.
- **Checked again in main.** Main sends only to the exact target allowed now, and rebuilds every
  batch from those fields alone for the local workspaces allowed (`minimalAskBatch`), at most
  256 KiB, refusing the whole batch otherwise. Stopping takes effect on the next batch: nothing
  allowed is kept anywhere else.
- **How.** `POST asks_endpoint {workspaceId, batch}` through main, with a token narrowed to
  `asks:mirror` and bound to the device key, the scope asked only of a server that names the
  endpoint. Batches are at most 16 events and 128 KiB. Offline, they wait and are tried again, up
  to five minutes apart.

### A hosted server's companion

A server that keeps a companion for each person in a workspace can show that same companion in the
desktop app: its one conversation, its work and what it waits on them for. Gram keeps nothing of it
and runs nothing for it. The server names three addresses in its discovery, all three or none, each
on its own origin; the app then asks for the `companion` scope at sign-in.

- **How it stands.** `POST companion_endpoint {workspaceId}` answers a `HostedCompanionView`
  (`packages/contracts/src/hosted-companion.ts`): its name and figure, a headline, its work as
  `needs`, `now`, `next` and `finished`, and `page`, where the person decides what waits on them.
  A `figure` Gram draws is worn here too; any other keeps the look picked on this computer.
- **Its conversation.** `POST companion_conversation_endpoint {workspaceId, limit}` answers the
  latest messages, whether a turn runs, and whether there are earlier ones.
- **A message.** `POST companion_message_endpoint {workspaceId, key, text, from}` sends what the
  person typed. `from` says which app it came from. A second send of the same `key` must not add a
  second message: Gram sends an unanswered one again with the key it had.
- **When.** Read only while a companion shows it: every two seconds while it works or just after a
  message, every ten at rest, and further apart, up to a minute, while the server can't be reached.
- **What the server owes.** Ask for `companion` at consent as the person's own choice, off until
  they tick it; answer `invalid_scope` for a sign-in without it, and the app says to sign in again
  and tick it; take every message as that person's, never with more than they hold; and keep
  decisions on its own page.

### The server's site, signed in, in the app's window

A server that names `site_session_endpoint` in its discovery lets **Open** on a workspace land
signed in, without a second sign-in in the window. The app asks for `site:session` at sign-in
only of such a server.

- **Ask.** Only for a window the person opened with their own click or Enter, main sends
  `POST site_session_endpoint {workspaceId}` with a `site:session` token, as every call,
  answered `{url, token, token_type: "DPoP", expires_in}`. `url` must be on the server's origin,
  or the window opens the workspace's page as before.
- **Load.** The window's first request is `GET url` with `Authorization: DPoP <token>` and a
  `DPoP` proof of the device key for that address and that token, with the server's last nonce.
- **End.** As the person signs out of the server here, main sends `POST site_session_endpoint/end`
  with a `site:session` token, which ends the sign-in there with its windows' sessions, then closes
  the server's windows and clears their partition, whatever the server answered. A sign-out the
  server didn't confirm is signed out here all the same and answered not ok, saying so.
- **What the server owes.** Give a token only for a workspace the token's person holds in the
  sign-in's organisation; take it once, within a minute, only with a proof of the key the sign-in
  is bound to, for the same person and organisation as the sign-in is now; refuse a request that
  carries an `Origin`; sign the window in only on that request, never from anything in an
  address; end the window's session when the app's sign-in ends or the app calls `/end`, and when the
  organisation's own rules would end the sign-in; let it set up nothing that would outlast or outgrow it (roles, invitations, sign-ins, keys,
  delegations, continuing exports and deliveries); ask for the scope at consent as
  the person's own choice, saying the app's windows are signed in as them; and send the window on
  only to a page of its own origin.

### The server's site in the app's main window

A server that names `workspace_pane_pages` in its discovery has a page for a workspace shown in a
pane of the desktop app's main window, beside the app's own sidebar and under its title bar: that
address with the workspace's id after it, on the server's origin like every other address. The
page mounts Gram's web app with `chrome: "pane"` ([Inside another app's window](EMBEDDED_WEB_APP.md#inside-another-apps-window)),
so it draws no sidebar or title bar of its own. The pane shares the site window's partition and is
signed in the same way, through `site_session_endpoint`: once that sign-in lands on the server's
page, the app loads the pane page. Keep Gram's own navigation under a base path the pane page
keeps, so a reload stays in the pane presentation. A server without the field opens in the site
window, as above.

### An orchestrator's view of its workspace

The orchestrator holding a workspace manages the Waiting on you of every thread in it (`workspaceId`): its workers, live or archived, those an earlier orchestrator spawned, threads that joined it, whoever added the item, the user included. A thread in another workspace, or in none, is refused, as is any thread that isn't that workspace's orchestrator naming another thread.

- `list_waits` without `threadId` lists the whole workspace's items, each with the `threadId` and title of its thread and `archived` or `merged` when that thread is archived or its pull request merged, so the item is likely stale. With a `threadId` it lists that thread's, the orchestrator's own included. Reading a worker's items doesn't mark them heard for the worker.
- `wait_on_user` with `threadId` and `id` edits another thread's open item in place: same id, same anchor, its chip restyled where it is. `resolve_wait` with `threadId` withdraws (the default), marks done or deletes one.
- Every edit, by anyone, adds an `edited` entry to the item's `history` with who made it (`by`, and `thread` when another thread did) and what it said before (`from`); the last `WAIT_HISTORY_MAX` are kept. The item's own agent hears of an orchestrator's edit or deletion with its next message.
- The digest counts every open item in the workspace. It names them all on a boot, and otherwise those of an archived or merged thread, flagged likely stale. `archive_thread` answers the open items the archived thread still has (`openWaits`).
