# Thread profiles

Up: documentation map

A thread profile is everything a thread is started with when something other than a person at the
composer starts it: a service Gram runs behind that turns its own templates into threads. The RPC
`thread.createFromProfile` takes one profile, whole, and starts a thread from it. It is one of the
[hosted features](DOCKER.md#hosted-features): with that setting off the call is refused and
nothing else in Gram changes.

The shape is `ThreadProfile` in
[thread-profile.ts](../packages/contracts/src/thread-profile.ts). It is decoded strictly: a key
the shape doesn't name is refused rather than dropped, so a supplier never believes something
was applied that this version doesn't know. A profile that is refused leaves nothing behind.

| Part           | What it is                                                     | What Gram does with it                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | `1`                                                            | Refuses any other.                                                                                                                                                                              |
| `name`         | The profile's name                                             | The thread's title until it gets one of its own.                                                                                                                                                |
| `source`       | An id and a version, in the supplier's words                   | Kept on the thread as given, so the supplier can tell which of its records a thread came from.                                                                                                  |
| `agent`        | `claude` or `codex`                                            | The agent the thread runs on.                                                                                                                                                                   |
| `charter`      | Standing instructions                                          | Added to the agent's system prompt at every session open, so it outlives a resume and a compaction.                                                                                             |
| `files`        | Text files, each at a path relative to the thread's folder     | Written into the folder before the first session opens. `AGENTS.md` goes here.                                                                                                                  |
| `skills`       | A name, a description, a body and further files each           | Written where the thread's agent reads a folder's skills: `.claude/skills` for Claude Code, `.agents/skills` for Codex.                                                                         |
| `model`        | A model, an effort, a gateway profile's id, fallbacks, choices | The thread's model. The gateway profile must exist here; its address and key are this Gram's settings. A fallback may name another agent (below). `choices` limits the thread's models (below). |
| `connectors`   | One MCP server by name and address, or none                    | Every session of the thread is held to that one server beside Gram's own, or to none, whatever the agent is configured with.                                                                    |
| `autonomy`     | `supervised`, `publish` or `full`; `publish` when absent       | The thread's outward gate, as a workspace's autonomy sets a worker's.                                                                                                                           |
| `workplace`    | `none`, `scratch`, or one to eight repositories                | `none` and `scratch` get a new folder of the thread's own under the data folder. Repositories are cloned and the thread works in worktrees of them (below).                                     |
| `input`        | The first message                                              | Sent once the thread exists. Without it the session opens and waits.                                                                                                                            |
| `role`         | `worker`, or `orchestrator` with the workspace's name          | `worker` when absent. `orchestrator` starts the orchestrator of a workspace made for it ([An orchestrator](#an-orchestrator)).                                                                  |
| `workerModels` | A list of `{ agent, model, effort? }`, or absent               | For an orchestrator: what its workers may run on beside the profile's model.                                                                                                                    |
| `replies`      | `sent`, or absent                                              | The agent sends what it tells the person with `message_user` ([below](#answers-that-are-sent)).                                                                                                 |
| `unattended`   | `true`, or absent                                              | Nobody is there to answer its cards: one left open for 10 minutes, a restart included, is declined, and the agent is told to go on without it. A form only a person can fill in stays.          |
| `commands`     | `none`, or absent                                              | The thread's sessions run no commands ([No commands](#no-commands)).                                                                                                                            |
| `sharedFolder` | `none`, or absent                                              | The thread has no part in its workspace's shared folder: its sessions aren't given it, and the `shared_*` tools say it has none. For a thread that reads what strangers wrote.                  |

## Answers that are sent

A person who only wants the answer reads a chat of nothing but what they were told
([`ShellThread`'s `view`](EMBEDDED_WEB_APP.md)). `replies: "sent"` makes the agent write for that
reader: its sessions have one more app tool, `message_user`, and its instructions say that only what
it sends with it reaches the person. A call takes the message as Markdown in `text`, and `more: true`
where another message follows.

An agent can forget. When a turn ends and nothing since the person's last message answered it,
neither a sent message nor closing words, Gram asks the thread for its answer, once for that
message. That holds for a later turn the agent opened by itself, where the first only promised more.
Left alone are:

- a question after which the person stopped a turn, or whose last prompted turn failed;
- a command that prints nothing, such as `/compact`, which asks for no answer of its own;
- a message answered with `reply` in the conversation outside Gram that it came from;
- a turn with a background task or a subagent still running;
- a turn that told the person something and left work that brings the thread back: a wake, a worker,
  a monitor, a merge on its way;
- a turn that a digest or another thread's message opened, once the person was told something. So an
  orchestrator that promised more and then lets a digest pass in silence isn't asked, and one that
  has told them nothing yet still is.

If the reminder brings nothing either, the simple view says that the agent stopped without an
answer. A promise of more counts as something there, so it isn't followed up. While a background
task or a subagent still runs, the view says that the agent is working.

Every orchestrator a person starts in Gram answers this way too, without a profile
([Talking to you](AGENTS_AND_FEATURES.md)). One started from a profile does so only when the profile
says `replies: "sent"`: without it, the service in front reads its closing words.

The workers an orchestrator starts don't take this over: they answer the orchestrator. What counts
as an answer is one rule, in
[sent-replies.ts](../packages/contracts/src/sent-replies.ts), that the reminder and the transcript
both go by.

## An orchestrator

A profile whose `role` is `{ "kind": "orchestrator", "workspace": { "name": "..." } }` starts the
orchestrator of a workspace of its own, rather than a thread that works alone. It is how a service
in front of Gram keeps a long-lived agent: everything for the agent arrives at the orchestrator as
a message, and it answers small things itself and hands real work to workers.

- **The workspace.** Made by the first start, under the thread's own id, and marked `fromProfile`
  (`Workspace` in `@gram/contracts`). It is named as the profile says, with a number after the
  name where another workspace has it. Its charter is a new workspace's at the profile's
  `autonomy`, with the profile's model as the orchestrator's and as its workers' default. The
  profile's `workerModels` (`{ agent, model, effort? }` each) are the others its workers may run
  on, of any agent, so one orchestrator can hand work to Claude Code, Codex and Grok Build side by
  side; absent, its workers run on its own model alone. Its one project is a folder of no repository under `profile-homes` in the data folder, which
  also keeps the profile for its workers.
- **The orchestrator.** In a folder of its own, made where a profile thread's folder is made (on
  `hostId`, or a headless server's default machine), laid with the profile's files and skills. It
  holds the workspace's slot, keeps the profile as any profile thread does, and so opens with the
  charter after the orchestrator's own instructions, held to the profile's MCP server beside
  Gram's own and to the stricter of the two levels. The profile's `input` is sent once it holds the
  slot. Gram refuses to open it on another model than the profile's.
- **Its workers.** A worker it spawns in the workspace's folder (`project` named as the workspace)
  gets a new folder of its own on the orchestrator's machine, laid with the profile's files and
  its skills where the worker's own agent reads them, held to its MCP server and level, and without its charter, which is the orchestrator's:
  the brief is the worker's. It works on no branch, and can't be given repositories beside it. A
  worker spawned in a repository works in a worktree, as in any workspace, once the repository is
  in the workspace.
- **Memory** is the workspace's, as any orchestrator's, and so are memory updates: each workspace
  a profile made reads only its own threads. `workspace.memoryUpdatesAfter` (1 to 1000) starts one
  by itself once that many new items have happened and 24 hours have passed since the last (see
  [when it runs](AGENTS_AND_FEATURES.md#when-it-runs)), for a person to review; absent, none starts
  by itself.
- **Asked again** under the same id, the start answers the orchestrator as it is, and makes
  nothing. A start that fails takes back the workspace, its folder and the thread.
- **What is refused.** A workplace of repositories (`profileProblems` says so), and a start with
  the machine named later: start it once the machine is online, with `hostId`.

## No commands

`commands: "none"` holds every session of the thread to running no commands, so its machine may be
one other threads share, each under a Linux user of its own. The Linux user is the outer wall:
what follows is what Gram adds inside it, and it doesn't replace it.

- **Which profiles.** An agent that can be held to it, which is Claude Code or Grok Build; a
  workplace of `none` or `scratch`; a worker. Any other profile is refused, and every other
  agent's session refuses to open. It holds on a resume, a recovery, a fresh session, a model
  change, a fork and a side chat, and the thread can't be switched to another agent.
- **Claude Code** has Read, Write, Edit, Glob, Grep, Skill, TodoWrite and WebSearch (where its
  gateway has it) beside the MCP tools, and no other. It may start helper agents (Agent), which
  have the same tools, work in the same folder and are held to the same checks. Every call is checked again before it runs:
  a file tool reaches the thread's own folder and its temp folder only, after links are followed,
  and writes in no `.git`. It loads no settings file, so nobody's hooks, plugins, permission rules,
  `.mcp.json` or `CLAUDE.md` apply, the folder's own included; say in the charter what the agent
  must know. The skills in the folder's `.claude/skills` are copied when a session opens, without
  their hooks, tool grants and inline commands.
- **Grok Build** has its file, search and connector tools, held to the same folders. A session
  opens only once Grok has said which tools it has and they are no more than those, and stops if
  that list grows. It starts no helper agents, since a helper there brings tools of its own. It doesn't open in a folder whose path has a glob character in it. Its skills
  are the folder's `.grok/skills`. In Plan it makes no edits. It also reads what Grok kept of
  sessions in this same folder, where Grok saves long connector answers, and no other's.
- **What is typed.** An `@` mention of a file outside the folder stays words, and so does a slash
  command that isn't one of the few that are safe. A file a person attaches is readable.
- **Gram's own tools** are the ones that show the thread to its person, wait on them and reconnect
  a connector ([held-tools.ts](../packages/server/src/app-tools/held-tools.ts)). No other is listed
  or can be called. `send_file` sends a copy, from the thread's folder only.
- **Its machine** needs a `gram-host` that keeps to this; an older one is refused. A host that runs
  no commands for anyone is [`GRAM_HOST_COMMANDS=none`](MACHINES.md#a-machine-that-runs-no-commands).

Approval gates and the profile's one MCP server hold as they do for any profile. What a connector
does is the connector's: one that runs commands somewhere runs them there.

## Asking again

A caller that may ask twice for the same start (a retry after a timeout, say) gives the thread
its id: `thread.createFromProfile({ profile, threadId })`, with a lowercase UUID it made itself.

- The first ask makes the thread with that id. Any later ask answers that thread as it is now and
  makes nothing, whatever profile comes with it. Two asks at once make one thread.
- The thread answered may be in error, when its agent couldn't open; it is still the thread.
- An id another kind of thread has is refused, and so is the id of a thread since closed.
- A person signed in through a fronting proxy names no id: theirs is refused. Otherwise an id
  they made ahead of the service's own start would be answered to that start as its thread.
- A start that failed left nothing, so asking again with the same id starts afresh.

## From a fronting platform's own service

A platform in front of Gram (see [fronted sign-in](REMOTE_ACCESS.md)) starts a thread with its own
signed statement for the path, role `service`, as it registers provisioned hosts:

```http
POST /threads/from-profile
Content-Type: application/json

{ "profile": { "version": 1, ... }, "threadId": "<lowercase UUID>", "hostId": "<machine id>" }
```

- The answer is `{ "threadId": "...", "created": true }`; `created` is false when an earlier ask
  under the same id made the thread. That earlier thread is answered only to an ask this start
  could have made it from: the same profile (what the thread keeps of it, `profileBindingOf`) and,
  where the ask names one, the same `startedBy`. Otherwise the id is held by someone else's
  thread, and the start is `409` with nothing made. The shapes are `ProfileStartRequest` and
  `ProfileStartResponse` in `@gram/contracts`, the path `PROFILE_START_PATH`.
- `threadId` is required here, so a retried call never makes a second thread. It shares one
  starter with `thread.createFromProfile`: an id asked for either way makes one thread.
- `hostId` places the thread on that joined or provisioned machine, on any server, as a headless
  one places what names none. An unknown, unconfirmed or offline machine, or this one, is
  refused with nothing made. Asked again under the same id naming another machine than the
  thread's, it is refused rather than answered.
- A refusal is `409` with `{ "error": "..." }`; a body that isn't the shape, or has a key it
  doesn't name, is `400`. With the hosted features off the path answers `404`.
- A person signed in through the proxy is refused it, and so is a paired phone. The local app
  may call it with its own sign-in. Each service call is on the record with the thread it made or
  found, whether it made it, and its machine.

## Before its machine

A platform that starts a machine for each new thread can show the thread while the machine
boots: it starts the thread with its machine named later, starts the machine, and names it once
it is online.

```http
POST /threads/from-profile
Content-Type: application/json

{ "profile": { "version": 1, ... }, "threadId": "<lowercase UUID>", "machine": "later", "startedBy": "<person id>" }
```

- **What is made.** The thread, at once, and nothing else: no folder, no session. The answer is
  `{ "threadId": "...", "created": true, "awaitingMachine": true }`. The profile's `input` waits
  in the thread's queue, which is stored and survives a restart, and so does anything sent to the
  thread while it waits. Asked again under the same id, the answer is the same thread, as it is.
- **How it reads.** The thread carries `awaitingMachine` (`AwaitingMachine` in `@gram/contracts`)
  wherever a thread is read, its summary included: `since`, `startedBy` when one was given, and
  `failed` once no machine came. Its checkout is on the machine `awaited`, which is no machine's
  id, so a client that doesn't know the state shows it as a thread whose machine is away.
- **How it looks.** Gram's web app shows the wait on the thread's own page: the first message as
  the person's own and not yet sent, that the machine is starting and for how long, and once none
  came the failure's sentence with Try again, which the app Gram is mounted in answers
  ([A thread started before its machine](EMBEDDED_WEB_APP.md#a-thread-started-before-its-machine)).
- **Whose it is.** `startedBy` is the id the fronting proxy states for the signed-in person. The
  first message is sent as theirs (`sentBy`), and until the thread is placed only they reach it.
  It is placed only on a machine started for them or for nobody. Without `startedBy` it is
  anyone's, as a thread on a machine started for nobody is. Leave it out where nobody signs in
  through a proxy: no call there is made as a person, so none would reach the thread.
- **What is refused.** A workplace of repositories: its checkouts are made on the machine, so
  start that thread once the machine is online, with `hostId`. `machine` together with `hostId`,
  and `startedBy` without `machine`. Each is `409` with nothing made.
- **Naming the machine.** `POST /threads/move-to-machine` with the thread's id, the machine's and
  the profile, as for a move (below). The machine's host makes the thread's folder with the
  profile's files, the thread is placed there, its session opens and the queue is sent; with
  nothing queued the session opens and waits. The answer is
  `{ "threadId": "...", "hostId": "...", "moved": true }`. Named again, at once or after a
  restart cut the first call short, it answers `moved: false` or places the thread then: the
  folder is made anew, and each queued message is sent once, as the same message. A naming that
  is refused (a machine that isn't online, one started for someone else, another profile than
  the thread's) leaves the thread waiting with its queue.
- **When no machine comes.** Nothing is dropped. A thread that has waited five minutes, as long
  as a session waits for a stopped machine, says so: `awaitingMachine.failed` gets when and a
  sentence for the person, and stays across a restart. The platform can say it sooner and in its
  own words, or that it is trying again:

  ```http
  POST /threads/machine-wait
  Content-Type: application/json

  { "threadId": "<lowercase UUID>", "failed": "The machine couldn't be started: no capacity." }
  ```

  With `failed` (at most 500 characters) the thread says that; without it the failure is cleared
  and the five minutes begin again. The answer is `{ "threadId": "...", "awaitingMachine": { ... } }`,
  and `409` for a thread that doesn't wait. Either way the thread keeps its queue, and naming a
  machine, however much later, places it and sends what waited. The shapes are
  `ProfileWaitRequest` and `ProfileWaitResponse`, the path `PROFILE_WAIT_PATH`; who may call it
  is as for a start.

- **In order.** Start the thread with `machine: "later"`; start the machine and
  [register it](PROVISIONED_HOSTS.md) with the same person as its `owner`, or as the one `person`
  besides an owner of no person's (a run's, say); once it
  is online, name it. If it fails to start, say so on `/threads/machine-wait`; to try again, call
  that without `failed`, start another machine and name it. The person asks for that with the
  page's Try again, which reaches your service through the mount's `machines.startAgain`.
- **With the hosted features off** all three paths answer `404`, and `thread.createFromProfile`
  takes no `machine`: it places the thread now, as before.

## Readable by one person

A start may name the one person who may see the thread, by the subject the fronting proxy states
for them, the same id as `startedBy`:

```http
POST /threads/from-profile
Content-Type: application/json

{ "profile": { "version": 1, ... }, "threadId": "<lowercase UUID>", "readableBy": "<person id>" }
```

- **What is kept.** The thread's `readableBy` (`Thread` in `@gram/contracts`), for good: no
  write changes or clears it, and the answer repeats it (`ProfileStartResponse.readableBy`). Asked
  again under the same id, a start must name the same reader, or none where the first named none;
  otherwise it is `409`. A reader that isn't printable or is over 128 characters is `409` too.
- **What inherits it.** Every thread it spawns (its workers), every fork of it, every thread its
  agent makes in a tool call, and every thread made in a workspace whose orchestrator has it. A
  thread joins or is adopted into a workspace only where the orchestrator has the same reader, so
  a workspace is all one person's to see or everyone's.
- **Who sees it.** Its reader alone, a member or a viewer. Anyone else, and any call with no
  signed-in person (the launch token, phone access), gets nothing of it: it is left out of the
  thread list and its snapshots, of every event a connection is sent, of search, of the closed
  threads and their reopening, of wakes, usage, sessions, terminals and the other lists that name
  threads, and a call naming it, or a workspace whose orchestrator it is, is refused as if there
  were no such thread, whether it reads or writes. Another thread's agent sees it only if that
  thread has the same reader: its tools leave it out of their lists and searches, and refuse any
  input that names it. Messages, interrupts and answers from the platform's inbound routes and
  `/asks/answer` reach it only for its reader.
- **Its workspace.** A workspace whose threads are private is left out for anyone else wherever
  workspaces are listed or named: `workspace.list`, the usage overview's per-workspace rows, the
  palette's filters (and what the helper model is shown for them), the workspace tools an agent
  calls, a finished worker found only in its archive, and a call that names it by its project
  (opening an orchestrator, a task) or by id (`workspace.save`), which answers as if there were no
  such workspace or project, and makes no other workspace over its folder. A name only it has is no
  clash for anyone else's. Once its orchestrator has closed, an edit is still held to the machine
  it last ran on. A project whose folder is the thread's own is left out of `projects.list`. Who
  may read a private thread is kept after it leaves the closed list, so none of this lapses at a
  restart. Its tokens still count in the usage overview's totals, which name no thread or
  workspace, so a breakdown seen by someone else may sum to less than the totals.
- **Its folder.** A call that names a path inside the thread's folder or worktrees is refused for anyone else in the same way, however the path is written: through a link that leads there, with `..`, or relative to another thread. A listing of a folder above it leaves it out. Behind a proxy, so is a call that names a path in a repository the thread has a checkout of, because another checkout shares its `.git`. This covers Gram's calls and Gram's own agent tools.
- **Shells.** A terminal that belongs to no thread is its opener's alone: nobody else lists it, reads it, types into it or closes it. A terminal that runs in a private thread's folder is closed to anyone else, whoever opened it. Behind a proxy, nobody else may open a terminal on a machine that holds the thread. While any thread is private, nobody at all, its reader included, may open a terminal on the server's own machine, wherever that thread's checkouts are, because the server's database holds every transcript. When a private thread is first placed on a machine, the terminals already open there for anyone else are closed, and on the server's own machine every terminal is closed.
- **A machine of its own from the start.** Place a private thread on a machine started for its reader alone, from its first start (`hostId`, or `machine: "later"` with that machine). Nothing a person did on a shared machine before the thread arrived (a file they copied, a process they left running outside Gram) is undone by placing it there.
- **What `readableBy` does not cover.** It is a gate on Gram's API, not on the machine's disk or operating system. A shell on the same machine, or the Bash and file tools of any agent running there, can read the thread's folder and worktrees directly, and the server's own database, which holds every transcript. Gram's server does not mediate these. A thread in a repository also shares its `.git`, and so its commits and branches, with every other checkout of that repository.

  So an embedding host must place a `readableBy` thread on a machine that only its subject reaches: one started on demand for that person, with clones of its own. A server that holds any `readableBy` thread should not offer server-local terminals, shared checkouts or shared machines to other subjects. Gram refuses what it can see: other people's terminals, shells on such a machine and calls into a shared repository, all behind a proxy. It cannot stop an agent's own tools on a shared machine.

- **What still reaches it.** The platform's own service routes (the event sink, moves, the
  export of a workspace), which are the embedder's, not a person's, and the server's own work.
- **Without it** the thread is everyone's to see, as ever.

### Readers beside its person

A thread readable by one person may also have readers (`Thread.readers`): people, by their
subjects, who see it as its person does but never act on it. The start may name them, and the
platform's own service changes them later, at any time:

```http
POST /threads/from-profile
{ "profile": { ... }, "threadId": "<uuid>", "readableBy": "<person id>", "readers": ["<id>", ...] }

POST /threads/readers
{ "threadId": "<uuid>", "readers": ["<id>", ...] }
→ { "threadId": "<uuid>", "readers": ["<id>", ...], "threadIds": ["<uuid>", ...] }
```

- **The set.** At most 200 subjects, each printable and at most 128 characters; duplicates and the
  thread's own person are dropped, and the answer gives the set as kept, sorted. `/threads/readers`
  replaces the set (an empty one clears it) on the thread and on every thread of the same person
  that came from it or works with it: what it spawned or forked, its workspace's, open or closed.
  `threadIds` names them. A thread without `readableBy`, or one that isn't there, is `409`. Only
  the first start under an id sets readers; a repeat leaves them, and `/threads/readers` changes
  them. Threads it spawns, forks or makes later get the set it has then.
- **Reading.** A reader gets everything a read gives its person: the thread in lists, snapshots and
  events, its transcript, search hits, outputs, attachments, closed entry, its files and diffs
  (`fs.file`, `fs.image`, `fs.search`, `git.diff`), its workspace's memory, docs and ledger: every
  call a viewer may make (`VIEWER_RPCS`) naming it or a path in its folder is let through for
  them. A listing a viewer can't make (`fs.list`) leaves the folder out for them as for anyone.
- **Never acting.** Any other call naming it, its workspace or a path in its folder is refused
  (`You may read that thread, but only the person it is for acts on it.`), as are the platform's
  inbound messages and `/asks/answer` from them, reopening it, its terminals, and shells on its
  machine. A reader's agents read nothing of it: an agent reads as its own thread's person, never
  as a reader, so nothing of it reaches a thread others may read.
- **What is not carried.** Moving a thread or a workspace to another server carries its
  `readableBy`, not its readers: the platform sets them again there.

## Moving a thread to another machine

A machine started for one thread may go away for good: one with no disk of its own is gone once
it stops. The platform moves the thread onto another joined machine, with its own statement for
the path, as it starts one:

```http
POST /threads/move-to-machine
Content-Type: application/json

{ "threadId": "<lowercase UUID>", "hostId": "<machine id>", "profile": { "version": 1, ... } }
```

- **What moves.** A thread started from a profile whose workplace is a folder of its own (`none`
  or `scratch`) on a joined machine. A thread still waiting for its first machine is placed by
  the same call ([before its machine](#before-its-machine)), with none of the conditions below
  about the machine it is leaving: it is on none. A thread in its profile's repositories moves too,
  when the call gives the profile: its checkouts are made again on the new machine, from the work
  last saved for them or else from the branch it started on. What
  was written since that save is lost with the machine.
- **When it moves.** Only while its machine is away: it is asked before anything is made, and
  again just before the thread moves, so a machine that dials in meanwhile keeps its thread and
  what was made for it on the target is removed. `hostId` must be a joined machine, online now.
- **Whose it stays.** A thread is for the person its machine was started for. It moves only to a
  machine started for the same owner and the same purpose (`owner` and `onDemand` as the machine
  records them), or from one machine of no kind to another. A thread on a machine started for it
  that names no owner (registered by an older build) moves only onto one that names its owner,
  which it then is for. Its owner and its lineage's
  stay what they were. A thread whose machine is no longer on record doesn't move: who it is for
  can't be told. Being the platform's service doesn't change this.
- **Nothing left behind.** The move claims the thread in its runtime before anything is made on
  the target, and holds the claim until the thread is placed (`ThreadRuntimes.relocate`). While
  it is held, a send to the thread is refused, and no delivery, turn or session starts. Any
  session of the thread stops first: an idle one, or one only opening for a message waiting on
  the old machine, whose message goes back to the queue. A thread at work doesn't move. The
  thread is placed only if nothing started meanwhile and it is still where it was. Once the claim
  lets go, the queue goes on, on the new machine, so a message sent while the old machine was away
  opens a fresh session there.
- **A machine gone for good.** With `"lost": true` the platform says the machine's compute is
  deleted, not away for a while. A turn still counted as running there (the machine took it with
  it) is ended as interrupted, and the thread moves; what was queued behind it goes on the new
  machine. With `GRAM_CONTINUE_CUT_TURNS=1` ([cut-off turns](EMBEDDING.md#cut-off-turns)) and
  nothing queued, the thread is asked, for up to three hours after the loss, to carry that turn on there, told to look before it repeats
  anything that reaches outside; `"continueTurn": false` leaves the turn to the thread's people.
  Without `lost`, a thread at work stays.
- **What comes with it.** The folder is made again from the profile, so what the thread had written
  is gone, unless the platform put the folder on the new machine first and says `"keepFolder": true`:
  what is there then stays. With `"replaceProfile": true` the profile given takes the place of the
  one the thread was started from, for a thread that ran no commands (`"commands": "none"`) and may
  now: only the charter and `commands` may differ. `continueWith` is what the thread is told as its
  turn is carried on, in place of Gram's words for a lost machine.
- **A thread started on an older server.** A platform leaves out of a start what the server doesn't
  know yet. Given again after the server is updated, the whole profile still counts as the one the
  thread was started from when it only adds `replies`, `unattended`, `sharedFolder` or fallbacks on
  another agent, and the thread keeps those from then on. Any other difference is refused.
- **The answer.** `{ "threadId": "...", "hostId": "...", "moved": true }`. `moved` is false for a
  thread on that machine already. Refusals are as for a start: `409` with `{ "error": "..." }`,
  `400` for a body that isn't the shape, `404` with the hosted features off.
- **Who may call it.** A person signed in through the proxy is refused it, and so is a paired
  phone. Each service call is on the record with the thread, the machine and whether it moved.
  The shapes are `ProfileMoveRequest` and `ProfileMoveResponse`, the path `PROFILE_MOVE_PATH`.

## A workplace of repositories

Each repository is an https or ssh remote with no credential in its address. Gram clones it once
under `profile-repos` in the data folder, with this machine's own git credentials, and fetches it
for each later thread. The thread gets a worktree of it on a new branch: the one the profile
names, else `thread/` and the start of the thread's id. The branch starts from `ref`, which is
the remote's branch of that name as just fetched, else a tag or a commit; without a `ref` it
starts from the remote's default branch. A `ref` the repository doesn't have is refused, never
replaced by the default.

The first repository is where the session opens: the thread's folder and its project. Every
repository is otherwise equal. The others are worktrees beside it that the thread works in too,
and each one's own `AGENTS.md` (else `CLAUDE.md`) goes into the session under "Rules for <repo> at
<path>", since the agent's harness loads only its working directory's. A Claude session also keeps
each one's `.claude/settings.json` deny rules; its hooks stay the first repository's. The
profile's files and skills are laid in the first only:

- A file the repository already has at that path stays as it is. The repository's own wins.
- Nothing is written through a link, so no file lands outside the worktree.
- What was laid is named in an exclude file of that worktree alone, so it shows in no `git status` and an
  agent's commit doesn't carry the supplier's files into the repository's history.

If any repository can't be cloned or can't give a worktree, no thread is started and the
worktrees made so far are removed. The clones stay for the next thread.

## On a headless control plane

A [headless control plane](DOCKER.md#a-headless-control-plane) runs no work itself, so a thread
started from a profile goes on the joined machine that takes whatever names none: the confirmed
machine online now that joined first. With none, the call is refused with the reason and nothing
is made.

- For a workplace of `none` or `scratch`, the machine's host makes the thread's folder under
  `.threads` in the folder it keeps its clones in, and writes the profile's files there. It is
  the one part of the host's own folders a session may open in, as a worker's worktree is.
- For a workplace of repositories, the worktrees are made on the machine from its own clones, as
  a worker's are, and the machine's host lays the files in the first, with the same rules as
  here: never over a file the repository has, never through a link, and kept out of its status.
- The host checks every path and the size of the files itself, whatever the control plane
  checked, and writes only in a thread's own new folder or in a worktree really inside its
  clones.
- A machine whose host is older than this refuses the thread, and says to update it.
- A start that fails takes the folder, or the worktrees, back from the machine.

## What a profile never carries

A profile holds no credential. The model's key is the gateway profile's, named by id. The MCP
server is an address alone, with no user, query or fragment in it and no headers: whatever runs
the session authenticates it to that server some other way.

## Who a supplier is

Whoever may call `thread.createFromProfile` is trusted with the thread it starts. The files it
lays can be an agent's own settings for that folder (`.claude/settings.json`, `.mcp.json`,
`.codex/config.toml`), with hooks and permission rules in them, so the autonomy level and the
charter bind the agent, not the supplier. What stays out of a supplier's hands: a path never
leaves the thread's folder or enters a `.git`, and the MCP hold is applied over whatever those
files say.

On a headless control plane those files land on a joined machine, so a hook a supplier lays runs
as that machine's user, with its git credentials, instead of in the server. The trust is the
same; what it reaches is the machine.

A profile only ever narrows a session. If the thread's role already keeps the profile's server
out, by an allowlist that doesn't name it or a denylist that does, the session opens without it.

## What the thread keeps

The thread keeps the charter, the autonomy level, the MCP server, the fallbacks, the models it
may run, whether it runs no commands and the supplier's `name` and `source` as `Thread.profile`. They are given to every session it opens,
after a restart, a close and a reopen, and to a fork of it. The files are in the folder and
nowhere else.

The thread starts in the mode an orchestrator's workers start in, since nobody is at its
composer.

## Limits

- A thread's folder stays where it was made when the thread is closed: under `profile-threads`
  in the data folder, or under `.threads` in a joined machine's clones.
- A profile names no machine. Only a headless control plane places these threads on a joined
  machine, and always on its default one.
- A thread waiting for its machine shows the first message as queued, not yet in the
  conversation: it is in the transcript once it is sent. A message of another thread, or a
  notice, sent to it while it waits is queued as well.
- Nothing in Gram starts a machine for a waiting thread, or tells whoever does that one is
  wanted: the platform that started the thread knows, and reads `awaitingMachine.failed` from the
  thread if it wants to know that the five minutes ran out.
- A headless control plane still clones a workplace's repositories itself, to read their remote
  and branches, so it needs credentials for them as well as the machine does.
- What a headless control plane can't run yet, a profile can't ask for there: Codex, and a model
  on a gateway profile.
- `fallbacks` are the thread's backups, in order, each on the profile's agent unless it names
  another. When its provider can't be reached, or is out of usage for more than ten minutes, the
  thread moves to the next by itself: a fresh session with the recent turns, under a divider, told
  to go on. A usage limit is the whole login's, so only a fallback on another agent is a way out of
  one. A safety refusal, a spend cap, a lost sign-in and a model the provider doesn't have never
  move it: there a person presses Continue on. An orchestrator and a fork don't move by themselves.
- `model.choices`, given even empty, limits the thread to its model, its fallbacks and these
  (`Thread.profile.models`), for a supplier whose deployment serves it no other. Its pickers (the
  prompt box, Continue in…, and for an orchestrator its workspace's Models) list only those, and a
  model change, a switch, a fresh session or an orchestrator model onto another is refused before
  anything stops. An alias counts by the model its row runs. Absent, any model.
- The one MCP server is passed to Claude Code as a remote server of that session and to Codex as
  a server in the thread's own config. Both are covered by tests on synthetic sessions, not by a
  run against a live provider.
- Codex refuses to open a session whose given server has the name of one already in its config,
  the folder's own included, since the two tables would merge and that table's token or command
  would go with the profile's address. Name the server something the machine doesn't use.
- On Codex the hold covers MCP servers. ChatGPT apps and plugins the account has stay as they
  are.
- These threads share one project, whose root holds every such thread's folder. Starting an
  ordinary thread in that project's root would put all of them beneath it.
- When the agent can't open, the thread is handed back in error, as `thread.create` does. Any
  other failure leaves no thread and no folder.
- A joined machine whose host is older than this feature opens the session without the MCP
  server rather than with more than the profile allows.
