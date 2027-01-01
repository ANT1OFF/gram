# Agents and features

[Up: Gram](../README.md) · Architecture

Gram's primary workflow is your own installed Claude Code or Codex CLI using its
existing subscription login. This guide owns feature and permission distinctions;
[verification](VERIFICATION.md#protocol-native-and-live-checks) covers testing and its limits.

## Overview

A **workspace** is one or more repositories with one orchestrator thread. The orchestrator is an
ordinary Claude Code or Codex session with Gram's coordination tools. It writes a brief for each
piece of work and spawns a **worker** on it; Gram creates the worktree and branch, so your own
checkout stays as it was. Workers report progress, ask questions and open pull requests. The
orchestrator answers what it can, passes the rest to you, and merges once the checks you
configured pass.

- **Adjustable autonomy.** The level decides one thing: what leaves your machine without asking
  you. **Ask first** asks before a push, a pull request or a merge; **Ask before merging** pushes branches
  and opens pull requests but asks before merging, closing a pull request, releasing or running a
  workflow; **Allow** asks about nothing and lets the orchestrator merge. A merge under Allow covers
  the workspace's own pull requests: open, not from a fork, in a workspace project, opened by the
  GitHub account `gh` runs as or by a bot (release-please, renovate), from any branch. Every
  unverified ownership check at Allow, including another person's PR, a fork, another thread's PR or
  a repository outside the workspace, refuses to the agent with the reason.
  It must fix the cause and call again; ownership doubts never raise a user card at Allow. How the orchestrator
  works with its workers is the same at every level: it answers a worker's waiting question when
  your brief, its memory or your own words settle it, workers message it and each other, and it
  restarts a worker's session. Approvals and plan requests stay yours. Only you can
  [pause a workspace](#pausing-a-workspace).
- **Hands-off or hands-on.** Every worker is a normal thread: open it to read the transcript,
  send it a message mid-turn, answer its question or stop it.
- **Discover.** A new workspace starts by discovering itself, and **Discover workspace** in the
  title bar's Workspace menu or the palette runs it again. It sends the orchestrator a message, as
  Tidy up does: one worker, briefed to only read, surveys each repo (what it does, how it builds
  and tests, open pull requests, failing CI on the default branch, open issues and branches with
  no pull request and no commit in 30 days). The orchestrator records what it found in a
  `repo.md` memory topic and asks one question with up to four starter tasks, each tied to a
  finding, to tick. It starts only what you pick, at every autonomy level. The worker's
  read-only limit is its brief, not a sandbox: under Ask first and Ask before merging, anything it tried to
  push or open would still ask you first.
- **Memory.** Each orchestrator keeps file-based [workspace memory](#workspace-memory) of goals,
  decisions and your standing rulings, which you can edit. An optional
  [memory update](#memory-updates-and-selected-harness-support) run consolidates it into a candidate you review.
- **Messaging.** The orchestrator sends briefs and messages to workers; workers send back reports
  and questions, and can message each other and their orchestrator directly, at every level of
  autonomy. Messages between threads are labelled with their sender and
  never shown as yours.
- **Models by assignment.** Each workspace lists the models its workers may use, with a note in
  your own words on what each is for, and the orchestrator picks by those notes: for example,
  implementation on Claude, independent reviews on Codex, small chores on a fast model and
  specialised work on a model you choose for it. A worker can ask for a **council**: up to three
  reviewers on different harnesses or tiers, each read-only by its brief, sending its findings and
  a score straight to the author, for at most three rounds before you are asked. With
  [other worker models](#other-worker-models) on, the orchestrator may go beyond the list when none
  of it fits.
- **Questions and approvals.** A worker asks a decision with options and its recommendation, and
  keeps working on what doesn't depend on it. The orchestrator answers only when the brief, a
  standing ruling or its memory settles it; otherwise the question reaches you as written.
  Actions your autonomy level holds back wait on an approval card, and changes to Gram's own
  settings always do. The call's tool row reads "Waiting for your approval" until you answer,
  and its card sits right under that row; a card whose row isn't in view waits above the composer.
  While a turn only waits on you, Stop steps back to an outline and the card's answer is the
  primary step.
  **Allow once** saves nothing; **Always allow…** first shows the exact rule the agent offered
  and its widest reach as Claude Code applies it: this thread's session, the repository with all
  its worktrees (`.claude/settings.local.json` at the repository root), the project's shared
  settings, or every project on the machine. It saves only on a separate confirming press, and a
  held key never answers a second card. Codex cards offer no "always", as they carry no rule.
- **Work.** Everything a workspace has under way is one list beside its orchestrator's chat (⌘J
  puts the keys in it), in the order it needs someone. **Needs you** has each worker's question or
  approval, answered in its row, and the workers that stopped. **To review** has open pull requests
  whose checks passed. **Ready to ship** has those someone said look good. Then come **Working** and
  **Shipped today**. An item opens in the same place, on its changes when they can be reviewed, at an
  address of its own (`?work=`): J and K go to the next and previous, A says Looks good and goes on,
  R asks for changes, Esc goes back. Looks good stands for one commit (`work.looksGood` in the
  settings, so on every device): a new push brings the pull request back to review.
- **Ship.** One button in the title bar (S) counts what is ready. Its sheet lists each pull request,
  the branch it merges into and what the orchestrator should do afterwards, merges them one by one,
  each only at the commit that was reviewed, and says which did not go and why.
- **Whose work it is.** Behind fronted sign-in, where more than one person's work is in a Work list,
  it says whose each line is (`Thread.startedBy`: who started a thread, and its spawner's person for
  what it spawns), shows one person's lines when they are picked, and names the first place two
  people's workers change the same files. One person's work, as the desktop app's always is, shows
  none of it.
- **Inbox.** Questions, approvals, plans, review requests, drafts, errors and steps from every
  workspace and solo thread collect in one list by kind, each answered in a pane beside it. Each
  row is two lines: what the item is about, wrapping before it is cut, then its workspace, its kind
  where the heading doesn't say it, its thread and age; its hover says the whole of it, and the
  whole question and its choices are in the pane. An approval's verbs take the keys its card in the
  thread does: <kbd>1</kbd> Allow once, <kbd>2</kbd> Always allow this rule…, <kbd>3</kbd> Deny. The Inbox opens
  as a dialog over the work, the same in Quiet and out of it and at every window size, and
  <kbd>⏎</kbd> or Open thread closes it and opens the item's thread at the turn that asked. The
  title bar's Inbox button, the sidebar's pill and <kbd>⌘⇧I</kbd> open it where it was left;
  <kbd>⌘⇧I</kbd> again or <kbd>Esc</kbd> closes it. <kbd>⌘⇧U</kbd> steps through its items at
  the turn that asked. Under each item the pane shows the asking thread's
  last few turns and what its edits changed. An answer can be taken back for a few seconds from
  one receipt: the Inbox's foot while it is open, above the orchestrator's composer after. The
  thread that asks keeps its own card too.
- **Approval cards.** An approval says in one sentence what a yes does, told from the request itself
  and never from the agent's words, with labels for what is delicate about it ("Deletes", "Uses the
  internet"). What Gram can't tell for certain carries "Not fully checked". The agent's own
  description stands under it, marked as its words. The exact command and every other argument the
  Allow covers are behind "Show the full command"; a request whose text hides characters is shown
  whole at once. It says in which folder a command works, what it could not name, and what the
  program that runs the agent warns of. A Codex request names each extra permission it asks for, and
  has no Allow when one can't be named or shown whole. Desktop notifications and the menu bar show the exact command, since an Allow there
  is only offered for one that fits.
- **Usage limits.** The title bar's meter shows the highest usage of any provider's window
  (its hover names which), neutral until 90% so amber stays for what needs you. Its popover's
  Open Usage goes to Settings → Usage: Claude and Codex five-hour and weekly limits with their
  pace against an even spread, Codex credits and what they burn, and 7- or 30-day history (see
  [accounts, models and speed](#accounts-models-and-speed)). Tokens by day, model, workspace and
  thread stay on the Usage page. A workspace can pause new workers
  near a limit, hold low-priority briefs until it resets and, if you turn it on,
  [offer another model](#offering-another-worker-model-at-a-limit). A thread held at a limit
  tries once before its reset, in a fresh session, when its machine's login is replaced or a
  turn goes through on a login Gram can't tell apart from its own; Resume (or an orchestrator's
  `restart_session` on its own worker) does the same. Refused again, it holds to the new reset
  and says the try was refused.
- **History.** Finished workers, done and archived threads and past CLI sessions in one
  searchable list (<kbd>⌘⇧H</kbd>). It is old work's one home: the sidebar's Done shows the three
  latest and hands the rest to History's Done chip, and a palette search that matches finished
  threads offers them there rather than beside the live ones. A solo thread settles into History
  on its own once its pull request merged, or after it has sat idle for the days set in Settings
  → General → Settle idle threads (7 by default; Never keeps it). Pinned, unread and waiting
  threads stay, and new activity brings a thread back. Mark unread on a row keeps a thread in
  view to come back to.
- **Snooze.** A solo row's Come back later and the palette (from anywhere, or a header's "…" →
  More…) snooze a thread for
  an hour, until 18:00, until 09:00 tomorrow, until Monday 09:00 or until a time you pick. It
  leaves the lists (a solo thread under a folded Snoozed line) and its header says "Snoozed until
  Fri 09:00" beside Unsnooze. It comes back unread at that time, or sooner when it asks you
  something, needs an approval or fails. The server keeps the snooze on the thread and times it
  with the wakes, so it survives a restart and one due while the app was closed ends at start.
- **Everything else.** Solo threads outside any workspace, a terminal, a diff view, a browser
  preview agents can drive with your approval, local dictation and optional AI helpers, each off
  until you turn it on.

### Events instead of polling

Agents don't sleep in loops or poll GitHub. Gram watches pull requests through `gh` and turns
changes into events that wake the thread that cares:

- **Monitors.** `pr_monitor` watches a pull request's checks, `pr_review_monitor` its review bot
  and reviewers, and `run_monitor` a GitHub Actions run such as a release build. Each sends one
  message when the checks settle, the bot posts a round or a verdict, a person approves or
  requests changes, the merge state changes, or the run completes. The review bot is an app
  account GitHub reports as one, whose login matches the bot's pattern; a person with a matching
  login is a person. A person's review reaches the agent only when they can push to the
  repository, and an outsider's change request doesn't hold `merge_when_ready`. Names, titles and
  review text from GitHub reach the agent fenced as untrusted content.
- **Wakes.** `schedule_wake` wakes a thread at a time, on the first of a set of pull request
  events (checks settling, a review bot's verdict on its head, a new push, a merge or a close), or
  on a [condition](#condition-wakes) such as a branch getting a new head or another thread
  finishing. `depends_on` wakes a thread whenever the pull request it depends on merges, closes or
  gets a new push.
- **Merges.** `merge_when_ready` waits for the workspace's merge review policy, required checks or
  a passing [local merge check](#project-local-merge-checks), and GitHub's rules, then merges
  pinned to the head it checked. An approval stands for the call it was given on: the same call
  again from the same caller joins its waiting card (`askedElsewhere`), while a worker's call and
  its orchestrator's are asked apart. A card is withdrawn if its PR merges or closes first. The
  card names the head and base it covers and whether the PR is from a fork. A user's approval is
  pinned to that base, and on a fork to that exact head: a retarget, or a push to the fork, merges
  and checks nothing until the user approves again.
- **Merge decisions.** Gram keeps the latest merge decision on each pull request, apart from any
  thread: armed, held or stopped through `merge_when_ready` or `set_auto_merge`, sent to GitHub
  from the app's merge button, declined on Gram's card or by the embedding app's policy, or
  uncertain when a card ended with nobody's answer or the app's policy couldn't be reached. A stop
  from a thread that never bound the PR is kept all the same, with no owning thread. A refused
  call keeps nothing, and refusing to turn a merge off is not a decline: it never replaces a stop.
  When Gram can't write a decision, an arm or merge isn't done and says why. A stop, or a change
  that leaves the merge held, still takes effect (on GitHub too) and the call says what wasn't
  recorded or saved. The record is never trimmed or deleted. Pull requests threads already held
  when it was made are recorded as found then, and a record it couldn't read in Gram's own shape
  leaves a store-wide mark. A merge card is reserved on its pull request before it is shown (and
  not shown when that can't be written). A person's rejection on it is recorded once, together with
  the card's ending, before anyone hears of it; when that can't be written the card stays open to
  be answered again. A merge freeze records each auto-merge it takes. One it can't record it still
  turns off, says so, and never turns back on. As the freeze ends it reads GitHub's head, then
  records arming again (`armed` by `freeze`) only while its record stands with no stop, decline or
  hold and no merge card open, and only then arms it. That record is the last point a stop or
  decline holds it back: one recorded after it leaves GitHub's auto-merge armed until someone turns
  it off (`set_auto_merge`) or holds the merge. A freeze ending that leaves an auto-merge off (a
  stop, decline or hold, a card still open or cut off, a record it can't write) tells the pull
  request's thread why, and nothing retries it: arm it again with `set_auto_merge` once the card is
  answered. A merge's whole exchange with the embedding app's policy, re-asks and cards included,
  keeps its pull request reserved until how it ended is recorded; one cut off, or a card that
  couldn't be stored, releases it with the decision left uncertain. At startup Gram retires
  reservations whose store session has ended. Each session holds its own SQLite lock
  beside the database from its first merge approval until shutdown. A busy lock or an
  inconclusive check keeps the reservation. An interrupted approval still blocks restoration
  and default arming. Upgrade 0027 changes the stored thread, approval, decision and launch formats
  together. Close older versions before upgrading. They cannot use the upgraded store.
  A pending merge approval at upgrade blocks default arming permanently for the pull
  request it identifies. If Gram cannot identify that pull request or read a card, it
  blocks defaults across the store. Questions, plans, unrelated approvals and requests
  to disable merging leave defaults alone.
  A thread coming into the store with an intent (a reopen, an import) leaves an
  uncertain decision where there was none, before any conflict strips that intent. A merge armed by
  default (none is yet; only a write where the pull request has no decision at all, not even a
  weak one, arms one) carries
  its own authorization. It stands only on its thread's main pull request under its own decision,
  checked on every write of the thread. A stop, a decline, a merge card raised on the pull
  request or any other decision that replaces its own revokes it, and an unbind, a move, closing the thread or any other write that drops it
  invalidates it for good. Its launch goes only under that exact authorization, its owner and main
  binding, with no merge card open; otherwise the launch ends for good, never retried, even when a
  fresh intent has taken its place. A merge's last safe stop is its launch's reservation: a stop
  or decline recorded after that says the merge may still land, to whoever recorded it (the
  `merge_when_ready` or `set_auto_merge` call, the call the host's policy refused, and the person
  rejecting a card, as a notification), and a stop after Gram saw the merge land says it had
  already merged, even after a restart.
  A thread a revocation changes shows it on its next update. Only Gram's own
  tools, cards and app actions are recorded: a merge, stop or approval made with `gh` in a shell or
  in another GitHub client is not.
- **CI reruns.** A worker whose machine may not rerun CI asks its orchestrator, which calls
  `rerun_failed_jobs` with the worker's `threadId` (and `repo` when it has several pull requests).
  Gram finds the pull request from the worker's own bindings, checks it is the workspace's own as
  for a merge, reads the head from GitHub and the Actions runs on that head itself, and reruns the
  failed jobs of each workflow's latest run with the user's own `gh` login. Only runs whose head
  sha, branch and repository are the pull request's own count. Nothing the caller sends reaches `gh`
  but that thread and repo. Each head gets one rerun: a `ciRerun` event with the worker, who asked,
  the head and the runs is written before the first request to GitHub, so a call cut off, timed out
  or refused still spends the head and a real failure can't be retried away. A new push gets one of
  its own. A run still in progress is refused, so the orchestrator sets a wake on
  the PR's `checksSettled` and calls again. It is an outward action: at `full` autonomy on its own
  worker it needs no card, below `full` or in a paused workspace the user approves it.
- **Digests.** Worker reports, finished turns, errors, long-open requests and pull request changes
  wake the orchestrator with one digest built from the current ledger. While its turn may use the
  computer you lend it, a digest waits: until that turn ends or can no longer ask your computer, and
  at most until 20 minutes after your last message from the desktop app. Each such message starts the
  20 minutes again; nothing the agent does moves them. It doesn't
  wait where your app takes requests from any of your threads and you lend it no apps, since a digest
  ends nothing there.
- **Routines.** A workspace's [routines](#routines) start a fresh worker (or brief the orchestrator)
  on a schedule: every day, every weekday or once a week at a time you set, or every few hours.

### Condition wakes

`schedule_wake` takes a `condition` from a closed union of kinds, instead of `onPr`:

| Kind               | Input                                                                                                 | Fires when                                                                                                                                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `branchMoved`      | `repo`, optional `branch`                                                                             | the branch (the repo's default branch when none is named) gets a new head, or is deleted                                                                                                                                                                         |
| `threadFinished`   | `threadId` of another thread                                                                          | it reports done, is marked completed, or is at rest after a report; or it is archived or closed, which also ends the wait                                                                                                                                        |
| `ciStuck`          | `repo`, optional `pr` or `runId`, `queuedMinutes`                                                     | a hosted job of the PR (the thread's bound PR by default) or of the run sits queued with no runner for `queuedMinutes` (15 by default), or a run waits for a maintainer's approval, as a fork's does                                                             |
| `machine`          | `metric: "load"`, `below`, optional `forMinutes`; or `metric: "diskFree"`, `belowGB`, optional `path` | this machine's 1-minute load average, absolute as `uptime` shows it, stays below `below` for `forMinutes` (5 by default); or free space on the volume holding `path` (the thread's repo by default) drops below `belowGB`, in GB of 10^9 bytes                   |
| `freezeLifted`     | `repo`, optional `branch`                                                                             | a [merge freeze](#merge-freezes) on it is lifted or expires                                                                                                                                                                                                      |
| `releasePublished` | `source` (`npm` or `github`), `name`, optional `after`, `minAgeDays`, `includePrerelease`             | the package or repo publishes a version newer than `after` (the latest when the wake is set, by default) that is at least `minAgeDays` old (7 by default, as Gram's Dependabot waits; 0 for none); prereleases and drafts don't count unless `includePrerelease` |
| `versionChanged`   | `target` (`gram`, `claude`, `codex` or `gh`), optional `from`                                         | the installed version changes from `from` (the installed one when the wake is set, by default): Gram's at the start after an update, a CLI's when Gram's launch checks next run                                                                                  |

The tool lists `condition` to a session as one flat object (`WakeConditionInput`): every kind's
fields, each optional but `kind`. The union spelled out cost over twice as much, read at every
session's start. `schedule_wake`'s description says which fields go with which kind, and the tool
decodes what it is given with `WakeCondition` itself, so the union still decides what is accepted;
a condition that doesn't decode is refused with the reason under `condition:`. The result's `when`
states the condition with its defaults filled in, so the description doesn't list them.

A condition wake is a wake like any other. It counts toward the thread's cap of five, the user sees
it on the thread's chip and in the ledger (`wakes when acme/app main gets a new head, else …`),
`cancel_wake` drops it, and its time (`at` or `inMinutes`, else seven days on) is its fallback. A
condition already met when the wake is set is refused. Once a look finds it met, the finding is
kept on the wake and delivered through the same path as a due time: to the thread as a message
with the facts in a `wake-event` block, or into the orchestrator's next digest. A parked thread or
a paused workspace holds it, and a restart delivers it as it was found.

Each kind has a source on the server (`packages/server/src/wakes/condition-sources.ts`), which the
engine (`packages/server/src/wakes/conditions.ts`) runs. A source takes the condition's baseline
when the wake is set, then looks at every pending wake of its kind on a poll and whenever its event
source says something may have changed. A look that finds the condition met fires only if a second
look, the kind's debounce later, still finds it met; the second look's facts are the ones told.
`branchMoved` polls GitHub every two minutes, once per branch however many wakes wait on it, paced
to the background share of the API allowance, with a 30-second debounce. `threadFinished` looks
when the thread changes or a worker reports, and every two minutes, with a 20-second debounce.
`ciStuck` polls every two minutes with a one-minute debounce, and `machine` every 30 seconds
with none. `releasePublished` reads a package's releases through the user's own tools: `npm view <name> time
versions --json` with the user's npm (its registry, proxy and cache; Gram never reads `.npmrc`), or
`gh api repos/<owner>/<repo>/releases` on github.com with the user's gh, paced to the background
share. A read answers for every wake on that package for six hours; a failed one is never met and
is tried again after twelve hours, then once a day. Looks run hourly over what was read, so a
release passes its age within the hour without another read. `versionChanged` starts no probe: it
reads Gram's own version, and each CLI's off the launch checks' runs (at start, on Re-check, after
an update from Settings), looking as each finishes, ten seconds after the start, and every ten
minutes. Neither of these two has a debounce.

To add a kind:

1. Add a member to `WakeCondition` in `packages/contracts/src/wake-conditions.ts`, and its words in
   `wakeConditionWhen` and `wakeConditionLabel`, and its fields in `WakeConditionInput`, the flat
   shape the tool lists (`wake-conditions.test.ts` holds the two together). Add new optional fields
   freely. A change to what an existing field means bumps `WAKE_CONDITION_VERSION`.
2. Write a `WakeConditionSource` for it: `arm` checks the condition for the calling thread, fills
   in defaults, takes the baseline, and refuses one already met. `look` must not fail, and answers
   met (with its facts), not met (with a new baseline, if any), or `undefined` when it couldn't
   tell. Give it a `pollEvery`, a `debounce`, and optionally a `changes` stream.
3. List it in `WakeConditionSourcesLive`, and name it in `schedule_wake`'s description.

### Routines

A routine is a brief kept in the workspace's charter that runs on a schedule, or when something
happens: a daily CI triage, a weekly dependency check, a review of each PR that becomes ready. Each
has a name of its own in the workspace, a brief of up to 4,000 characters, and exactly one of a
`schedule` or an `on` event. A schedule is `every` `day`, `weekday` or `week` `at` a 24-hour local
time (for `week` a `day` from 0 for Sunday to 6, Monday when absent), or `every` `hours` with
`hours` from 1 to 168, counted from its last run. An event is one of a closed list, seen by polling
through the user's own `gh` and npm (no webhook, no public endpoint), why these four in
the survey:

- `reviewRequested` (optional `repo`, `owner/name`): a review is requested from the user, as
  Notifications' review requests list it, once the review holds there let it through. It reads that
  poll's list and needs review requests on; while they are off the routine says so.
- `prReady`: a pull request in the routine's `project` opens ready for review or leaves draft;
  bots' PRs aside. One small GraphQL read every 10 minutes.
- `ciFailed` (optional `branch`, the default branch when absent): the newest commit on the branch of
  the routine's `project` with a completed Actions run has one that failed, timed out or couldn't
  start; PR runs aside. One REST read every 10 minutes.
- `releasePublished` (`source` `npm` or `github`, `name`, optional `minAgeDays` 0 to 90, 7 when
  absent, and keyed alike either way): the package publishes a stable release past the last one it
  saw, at least that old. Its first look takes the newest release already that old, so a younger
  one still fires once it is. Read at most every six hours; a burst of releases is one event, for
  the newest.

Each run starts a fresh worker in its `project`
(the home project by default) on its `model` (the roster's default by default), or, with `target`
`orchestrator`, puts its brief in the orchestrator's next digest. A workspace keeps at most eight.
Every write of the charter gives a routine without one an `id`, the one its name had if it had
one, so its runs follow it through a rename.

Three ways change them, all through the charter's one write path:

- Settings → Routines (also in the palette's Go to, and under Workspaces & merging) lists every
  workspace's routines, as a workspace's own settings do under Routines. Either adds, edits, turns
  off, removes and runs one now, and shows each one's last and next run (an event routine: whether
  it is watching, how many events wait, or why it can't look); a routine is edited in a dialog that
  names its workspace, whose When picks On a schedule or When something happens, then the event and
  its few fields. Each change saves with Undo.
- The orchestrator keeps them with `routine_create` and `routine_update` (`remove: true` deletes
  one). Their schedule is a few words: `daily 09:00`, `weekdays 09:00`, `weekly mon 09:00` or
  `every 6 hours`; or, instead, `on` an event in a few words: `review requested [owner/repo]`, `pr
  ready`, `ci failed [branch]` or `release npm|github <name> [min-age <days>]`. A routine is a standing change to the charter that starts work with nobody
  there, so adding one, turning one back on, or widening one (its schedule or event, brief, project,
  model, target or name) always asks the user, from the orchestrator as from a worker: a forced card for
  that call, showing the routine in full, that `bypassPermissions` and Allow for pushes and merges don't lift.
  Turning one off or removing one only takes autonomy away, and the orchestrator does that without
  a card. A change is pinned when the card is raised: the routine by its id, and exactly what it is
  and will be, both shown on the card. The approved call applies that and only that, and refuses if
  the routine changed meanwhile. A worker is bound `routine_create` alone.
- Settings by chat: `settings_propose` with `workspace.routines`, the whole list (each with its
  `schedule` or its `on` event), each brief in full on the card the user approves.

The orchestrator's charter names them, and an open session is told when they change.

How a run goes is the engine's (`routines/routines.ts`), its state kept in the workspace's outbox
under the routine's id:

- A routine's worker is the orchestrator's, spawned through the same `spawn_worker` path, so the
  workspace's autonomy, worker cap, limits, approvals and merge gates apply unchanged. The spawn is
  unattended: a run never raises a card. What would ask the user (one worker past the cap, a repo
  outside the workspace, the limit threshold's question without an answer for that window) refuses
  instead, the cap and the repos checked under the spawn's own lock so a racing spawn is counted,
  and a held brief of a routine keeps that rule when it is released. The run is recorded as failed,
  and the orchestrator's next digest says why. Its brief opens by naming the routine, and its
  header says "From routine <name>".
- Each run is one occurrence, claimed before it starts anything; the claim's request id is its
  spawn's, so a run a restart cut short finds its worker again and finishes one a crash left
  without its brief. The claim stays until the occurrence settles: while its brief is held, being
  released, or its worker is live, a due run is skipped and recorded so. Its phase is read from
  durable facts under the lock every release of a held brief takes.
- Every launch of a routine's worker goes through one admission, called while the spawn lock is
  held: a scheduled run, Run now, a held brief's release (by a reset, a probe or the user, after a
  restart too) and a half-made worker's recovery. It reads the routine as the charter has it then.
  One removed launches nothing; a scheduled run or a held brief launches nothing for a routine off,
  toggled or rescheduled since its run was decided; otherwise the worker starts with exactly the
  routine's brief, name, project and model then. A held brief it refuses is let go, not kept. A
  half-made worker is finished only in the project it was made in, and with the routine's name and
  model as admitted: one whose routine moved to another project, or to a model it can't switch to,
  is closed, and the next run starts a fresh one.
- A routine new, turned on again or given a new schedule is reckoned from then, never run for a time
  it missed. The charter's write path counts each turn off or on as a new generation, so a run that
  waited while the routine went off and on again reckons from then instead of running. Turned off,
  it keeps its claim, so a run still going is followed to its end and a
  worker a crash left half made is still finished; removed, its state goes, and a run that was
  under way doesn't bring it back. A run missed while Gram was closed runs once, a minute after the next start, never
  once per miss. A paused workspace pauses its routines: a run that falls due waits and runs once
  on the resume. An orchestrator routine's note goes into the digest once per occurrence.
- On a hosted server, a due run whose orchestrator's machine is stopped has it started and waits for
  it, up to 10 minutes, before it claims anything (`routines/machine-wait.ts`); then it is recorded
  as failed. After a run that had the machine started and failed, no run starts it for an hour, then
  two, up to 12, until one goes through. Run now has it started and says to try again.
- Times are read in the machine's time zone, so a daylight-saving change keeps 09:00 at 09:00; a
  time the change skips runs once that night.

An event routine comes due at each look instead of at a time, and its watch is kept in its state
(`trigger`) beside its runs:

- A look runs outside the engine's lock, since it may read GitHub, and what it found is merged under
  the lock only if the routine is still what was looked for. A look that couldn't tell (offline, out
  of the background allowance, the review-request poll not run yet) changes nothing, and after six
  in a row the row says so; one that can't look (gh signed out, no GitHub origin, a branch without
  CI runs) says why on its row.
- The first look after the routine is new, changed (another event or parameter) or turned on again
  records what is there as seen and fires for none of it. So does a look at another repository
  (or branch) than the one it seeded on: the routine's project, the home project or the origin
  changed. Turned off, its watch goes; its last run's time stays, so the cooldown holds across an
  edit.
- Each occurrence has a key (a PR's repo and number, a commit, a version), recorded as seen when it
  is first found, so it is delivered at most once, across restarts too. One that came while Gram was
  closed is found at the next start's look.
- A run delivers what waits, at most five events listed and the rest counted, taken out of the
  queue in the same write as its claim, so a run a restart cut short resumes with its own events.
  New events wait (at most 20, the oldest dropped and counted) while its last occurrence is
  unsettled, for 15 minutes after its last run, and while the workspace is paused; then they go in
  one run. While a live worker or a held brief holds them, the row says which. It is admitted,
  capped and refused like a scheduled run, but a run that started nothing (refused, no orchestrator,
  a limit, an error) puts its events back to wait, and the cooldown paces the retry; the
  orchestrator hears of a failure once, not at each retry. A run a restart cut short resumes with
  its events whenever it comes up, a pause included; a Run now a restart cut short puts its events
  back.
- The events reach the brief after the routine's own words, in a fence marked as untrusted
  external content: a title, a login or a workflow's name is someone else's text, data and never
  instructions. Run now runs it with what waits, or with none.

Source: [routines](../packages/contracts/src/routines.ts), [engine](../packages/server/src/routines/routines.ts),
[schedules](../packages/server/src/routines/schedule.ts), [events](../packages/server/src/routines/events.ts),
[tools](../packages/server/src/routines/tools.ts).

### Merge freezes

`merge_freeze` holds Gram's own merges onto a branch of one of the caller's workspace's repos (its
default branch unless one is named) for a reason, for at most 60 minutes. The thread that froze it
renews it by calling again, up to four hours from when it was first set; then it ends, the merges
it held go, and holding the branch again takes a fresh freeze. `allow` names up to four PR numbers that may still merge, such as the
release PR a cut freezes `main` for; a renewal without it keeps the list. While it stands,
`merge_when_ready` waits for every other PR and records why on the PR
(`main is frozen by "<thread>" for <reason> until HH:MMZ`), and `set_auto_merge` refuses them. A
merge whose last check passed, from `merge_when_ready` or `set_auto_merge`, is launched under a
fence the freeze also takes, so a freeze is either seen by that check or set after the launch. The
fence covers that merge's fresh read of GitHub too, so a freeze can wait behind a slow `gh` call
in flight. `set_auto_merge` reads the PR's base afresh when a freeze stands on its repo, so a PR
retargeted onto the frozen branch is held too.

GitHub merges a PR whose auto-merge is armed by itself. So a freeze turns off GitHub auto-merge on
the open PRs into its branch that a Gram thread binds (the allowed ones aside; a PR a thread only
follows is someone else's and left alone), keeps them on the freeze with the head commit each
stood on (each one before GitHub is asked, so a quit partway loses none), and arms them again with
the same method when it ends, pinned to that head with `--match-head-commit`. If another freeze
stands on the branch by then, they are handed to it instead, and one set while they are being
armed again waits for that, then takes them down in turn. The pin holds when Gram arms it: a PR
whose head moved during the freeze (or one kept without a head, from before freezes recorded it)
is not armed again, and its thread is told why. A PR whose auto-merge someone turns off, whose merge is held, that is
unbound, or that closes or merges during the freeze is let go of at once and never armed again;
nor is one whose thread is archived, babysat or in a paused workspace when the freeze ends. It can't stop a person merging, auto-merge on a
PR no Gram thread binds, or an entry already in a merge queue.

Only the thread that froze it, or its workspace's orchestrator, can lift it. It always ends at its
expiry: every read checks the time, whatever the timers did, so a thread that stopped, or a
restart past the expiry, never keeps it. A closed thread's freezes end with it. Its end looks again
at every armed merge in the repo, and fires `freezeLifted` wakes.

## Accounts, models and speed

Claude Code and Codex run every role. [OpenCode](#opencode) and [Antigravity](#antigravity) run chat threads, orchestrators and
workers at every setting for pushes and merges, but no memory updates. [Grok Build](#grok-build)
runs chat threads and can orchestrate or work in a workspace at
Allow for pushes and merges without a host decision hook. Select one when starting a thread. Signed-out agents remain selectable and
explain login/retry. New defaults come from CLI discovery: Claude Code, then Codex, and only when
neither lists a model, Antigravity, then Grok Build, each on the model its CLI starts on. An
explicit saved model, effort, speed or gateway profile remains authoritative. **Retry models** and
**Re-check** refresh discovery after login changes, every agent's model list included, without
interrupting held Codex sessions. Codex checks account status and follows all model pages; known
sign-out errors withdraw stale listings. Diagnostics distinguishes ChatGPT login, API-key
billing, signed-out and unknown status. Settings → Agents, Diagnostics → Tools and the welcome
also look for `agy`, `grok` and `opencode` and show the version found; their sign-ins live where
Gram doesn't read (a keyring, a login file), so they show as unknown, and any one of them installed
is enough to start a thread. A listing or support check is not account
entitlement, remaining quota or proof that a turn will succeed.

Subscription limits come from CLI-owned account queries at startup and about every
minute while idle, with refresh from the Usage page. Claude Code supplies structured
`/usage` data; Codex supplies `account/rateLimits/read`; Grok Build supplies its plan's credit share
for the week (`x.ai/billing`), which shows as a weekly window only, since Grok has no 5-hour one. Turn events update the same
kept readings between polls. Usage cards, the title bar and overview sidebar use
the same five-hour and weekly windows, with 24-hour reset times. A successful
sign-out or unavailable response removes that provider's readings; temporary query
failures retain the last observation and its age. Gateway limits stay separate.
Gram keeps each window's share, peak and reset, and Codex's credit balance, in quarter-hour
buckets for 35 days (served by the hour for a month), pruned as they age. It keeps only those
numbers, never tokens, logins or account identifiers, and only for the CLI's own login.
Limits are per account, so they are not split by workspace or thread.

Standard/Fast speed is separate from reasoning effort. New choices default to
Standard; Fast is offered only with CLI/model support. Claude Fast is separately
billed outside included Pro/Max usage; Codex Fast uses more allowance/credits.
API-key sessions follow API billing. Gram preserves provider availability checks.

Gateways are opt-in URL/key profiles, selected explicitly. Saved keys or gateway
defaults never silently replace a local subscription. Gateway children keep their
credential homes isolated; local CLI authentication is not copied into them.
Gateway keys stay in Gram's local vault; subscription credentials stay isolated per provider.
Manual MCP configuration and each agent's own sign-in remain available; an agent may also
propose a server, which is added only on your approval (`mcp_server_propose`). Restricted
Codex sessions disable plugin/apps loading and refuse excluded MCP servers that
remain enabled, while preserving the configured built-in search policy.

Settings → Gateways can explicitly import URL/model profiles from OpenCode or
Codex configuration. OpenCode key import remains a separate consent-based action
for the matching endpoint; no OpenCode executable is invoked. Gram does not scan,
import or select gateway profiles on startup. An import never changes a thread's
subscription choice or grants helper-context consent.

Source: [Claude adapter](../packages/agents/src/claude/index.ts),
[Codex adapter](../packages/agents/src/codex/index.ts),
[gateway credentials](../packages/server/src/gateway/credentials.ts).

## Grok Build

Grok Build is xAI's coding CLI (`grok`). Gram runs the one on your login-shell `PATH`, on the
sign-in it already has, so a thread on it spends your Grok subscription, not an API key. Gram
never reads or copies its credentials; sign in with `grok login` in a terminal. A thread that
starts while the CLI is signed out fails with that instruction in the Inbox.

Each thread runs its own `grok --permission-mode default agent --no-leader stdio` and drives it
over the [Agent Client Protocol](https://agentclientprotocol.com). It runs in a home of Gram's own,
in Gram's data folder, whose `.grok` shares only your `auth.json`, by path. So none of your own
setup reaches a Gram thread: not your `~/.grok` config, MCP servers, plugins, hooks or memory, and
not the Claude Code and Cursor settings, allow rules, MCP servers, skills and rules Grok would
otherwise read. A repository's own `.grok` hooks and MCP servers, and its `.mcp.json`, wait for
folder trust, which that home holds none of, and Gram drops `GROK_FOLDER_TRUST` from the
environment so trust can't be switched off. Nor does anything a session leaves in that home:
each time `grok` starts, Gram empties it of all but its sessions (and their index), the link to
your login, the worktrees its subagents work in, its agent id, logs and lock files, then writes its
config again. A session's scheduled loops (its `resume_status.json` and `resources_state.json`)
aren't kept either, so none starts again by itself. The second also holds Grok's to-do list, so a
resumed session starts with an empty one, though its conversation still names the items. Grok
refuses its agent's own edits to that config, and shell writes that name a config path there (a
redirect, `cp`, `tee`), in every mode. It doesn't see what a script the command runs writes.
Allow all removes Gram's own card for those paths. Grok's native refusals still apply.
In Grok Auto, with or without an outward gate, Gram checks shell command text, reading quotes and
backslashes as the shell would and a variable inside a name as any text. That check stops slips,
not intent: a symlink outside the home, a wildcard or a loop over the folders above it, a script
written earlier or a path computed at run time can each hide the target from it.
Connector answers too long for Grok's context are saved whole in that home, in the session's
`mcp` folder. Auto lets a command that names only its own session's folder there through without
a card, whether it reads or changes those answers. It still asks when the command names anything
else in the home, enters or links to that folder, or spells a usual way out of it. A path computed
from the folder at run time can hide its target here too.
Auto also lets a command only list names in that home (`ls`, or a `find` that runs, writes and
deletes nothing), when everything else in the line is known to do no more than print, such as
`echo`, `head` and `grep`. Reading a file there still asks, and so does listing in a line that runs
any other program, writes to a file, or has a substitution, a loop, a heredoc or a variable other
than `HOME`.
A Python script may use `ln` as a name of its own while it reads a saved answer, and in Auto a
`node -e` script that only computes and prints may hold regular expressions such as `[a-z0-9]*`
without a card. A script that could hand either to a shell or to the file system still asks.
Grok can still write to its subagents' worktrees.
Leaving Allow all does not undo configuration changes. Gram resets the configuration the next
time Grok starts. Grok threads share that home, so a change by a Allow all thread can also affect
another running thread, even one in Auto or Ask. Commands still see your `HOME`.
The session takes the thread's permission mode, as Claude Code and Codex do. Here's how
the composer's modes map to Grok Build.

| Mode        | Grok Build                                                                      |
| ----------- | ------------------------------------------------------------------------------- |
| Ask         | `ask`: every call its own policy doesn't clear comes to you as an approval card |
| Allow edits | `ask`, with Gram allowing edits itself                                          |
| Plan        | Grok's plan mode, asking                                                        |
| Auto        | Grok's auto classifier                                                          |
| Allow all   | always-approve                                                                  |

Under the outward gate (a supervised orchestrator's push, PR and merge checks) the session always
asks, whatever the mode, and Gram lets through what the gate doesn't stop. Grok's own policy
clears some calls without asking even in `ask`, such as writes inside the folder, as Codex's
sandbox does. An approval card offers once, or for the session where Grok offers that. Grok
remembers no approval past its process and keeps no memory between sessions, so no grant or note
from one session reaches the next.

Grok keeps the conversation; Gram resumes it by id after a restart. Models and their efforts are
the ones the CLI lists. Each turn reports its tokens, reasoning tokens and context, and a price
Grok works out, which Gram adds up as it does Claude Code's. Grok Build can run chat threads, orchestrators
and workers. It uses no gateway profile and cannot run memory updates.

To orchestrate with Grok Build, sign in with `grok login` and select it explicitly in a Allow
autonomy workspace. A chat default alone never selects Grok as orchestrator. For a running
workspace, choose **Start fresh in Grok Build** under Settings → Workspaces → Models or
pick a Grok model from the thread. Moving to or from Grok starts a fresh session in the
same thread. Workspace memory, charter, ledger and running workers carry over.

Grok Build cannot enforce the outward approval gate for all external connector calls.
Gram refuses Grok orchestrators and workers under Ask first, Ask before merging or a host decision hook.
Switch the orchestrator to Claude Code, Codex, OpenCode or Antigravity before lowering autonomy.

A role's standing instructions reach Grok Build through its
system prompt (ACP's client system prompt where the CLI advertises it, else `_meta.rules`), and
Gram's app tools, the thread's MCP server lists, its slash commands, attachments (images inline)
and its past sessions all work as for the other agents. What the shared ACP harness shows besides
is under [Antigravity](#antigravity).

For xAI's API on a key instead, add a gateway on `https://api.x.ai/v1` in Settings → Gateways.
Codex and OpenCode are offered its models there (Claude Code isn't: xAI no longer serves the
Anthropic API), with the prices xAI lists, which OpenCode threads show as cost.

Source: [Grok Build adapter](../packages/agents/src/grok/index.ts).

### OpenCode

OpenCode runs on your own config and sign-ins: its providers, MCP servers, plugins and rules reach a
thread. A repository's own `opencode.json` doesn't. Gram needs OpenCode 2.

- **Asking.** Gram sets each session's permission rules, so under the outward gate OpenCode asks
  before every command and connector call, in every mode, and Gram answers what doesn't leave the
  machine itself. OpenCode has no Auto, so an orchestrator or a worker on it starts in Allow all and
  still asks where the workspace says so. "Always" is held by Gram for the session. An answer saved
  in OpenCode itself that would skip the gate stops the session from opening, with the answer named.
- **Connectors.** A workspace's Connectors list turns servers of your own config off for its sessions.
- **Models and effort.** OpenCode's models, with the efforts each one lists.
- **What you send.** Images and PDFs up to 10 MB and text files up to 100 KB go with the message.
  Any other file is named by its path.
- **Conversation.** Questions, slash commands, compacting, branching from a message, going back to
  one, side chats, and stopping a subagent or a background command all work.
- **Commands under a gate.** Where the workspace makes OpenCode ask, only `/compact` is offered: a command of
  yours or the repository's can run a shell line that asks nobody, and can take a built-in's name.

It runs no memory updates and can't hand over a session, so moving to or from it starts fresh.

## Antigravity

Antigravity is Google's coding CLI (`agy`). Sign in once by running `agy` in a terminal on the
machine that runs your thread, under the same account as Gram. Gram uses the CLI on your
login-shell `PATH` and your Google AI plan. The CLI can use your OS keyring directly.

On Linux without a keyring, Gram takes a private copy of the CLI's active sign-in file each
time it starts Antigravity. Gram never reads the contents or writes changes back to `~/.gemini`.
Signing out with `agy` removes Gram's copy on the next start. A running thread may stay signed
in until it ends. This works with Google's reusable refresh tokens. If a refresh invalidates
the previous token, restart the thread to pick up your current sign-in. If the original is
also invalid, run `agy` to sign in again.

Each thread runs its own `agy acp` and drives it over the
[Agent Client Protocol](https://agentclientprotocol.com), as Grok Build's threads do (both sit on
one shared ACP harness). Gram keeps a separate config folder (`--gemini-dir`, in Gram's data
folder). Your `~/.gemini` settings, permission rules, hooks, MCP servers, plugins, skills and
global rules stay separate. At each start Gram resets that folder, keeping conversations and
their index, the CLI's sign-in method, installation id and logs. Gram writes its settings again
and the CLI rebuilds the rest, including its built-in skills. In Allow all, Gram lets
commands and edits there through, including reads of long tool outputs saved under `brain`.
Leaving Allow all changes how Gram answers new requests immediately. Settings, hooks and MCP
server definitions changed in Allow all can still affect the running agent until the next
Antigravity start, when Gram resets the configuration.

Other modes keep the folder check for commands and edits sent to Gram. In Auto, Gram asks about
structured edits through symlinks that lead into a guarded folder or cannot be resolved. It also
asks about files with multiple hard links because a different name may be in a guarded folder.
In Auto without an outward gate, Gram shows requests Antigravity escalates. With a gate, Gram
checks command text and targeted globs. A symlink outside the folder or a path computed at run time can hide the
target of a shell command from that check.
`HOME` stays yours, so the commands it runs see your home as usual. Settings →
Connectors still shows and changes your own `agy`'s MCP servers, for use outside Gram. The session is always
put in the thread's mode, never a default of Antigravity's own:

| Mode        | Antigravity                                                                                |
| ----------- | ------------------------------------------------------------------------------------------ |
| Ask         | `default`: every write, command, web and MCP call comes to you as an approval card         |
| Allow edits | `accept-edits`, with Gram also allowing edits inside the thread's folders                  |
| Plan        | Antigravity's plan mode                                                                    |
| Auto        | Antigravity's `auto` mode; what its classifier won't run comes to you as a card            |
| Allow all   | `default`, with Gram allowing every call itself, so leaving Allow all takes effect at once |

Under the outward gate (a supervised orchestrator's push, PR and merge checks) Auto runs in
`default` too, so every command asks, and Gram lets through what the gate doesn't stop; any call
carrying a command line counts as a command, whatever kind Antigravity gives it. A call to a
connector shows its card in every mode, Allow all included, and one from a subagent or a workflow
script's agent does too. So does typing into a command that is still running, which Antigravity
asks about only because of a hook Gram writes in its own config folder. A hook can also swap one
call for another after its card is made, and Antigravity reads its hooks again at each prompt and
for each subagent. So in every Antigravity thread Gram looks at that folder and at the work
folder's customizations (below) before each prompt, before each answer to a request, and four
times a second while it works. If its hooks changed, or hooks, plugins, sidecars, agents or MCP servers
appeared, the request is refused and the session stops; the next message starts it on fresh ones. It is a guard, not
a wall: a program that swaps a file and puts it back between two looks isn't seen. A subagent that asks for its
own copy of the repository (`Workspace` `branch` or `share`) is refused with that reason, because
that copy is made from the commit, where Gram doesn't look; Antigravity can start it again in the same folder
(on Windows the refusal ends the turn). A workflow
script you approve can still start one in such a copy. Reading a connector's
resource asks nothing, as with Claude Code. That
holds from Antigravity 1.6.0 (checked by running it); a thread under the gate won't open on an
older one. On a sign-in without Antigravity's own auto mode, as on a bare Gemini API key, Auto runs
in `default` and asks. An approval card offers once, the only grant Antigravity offers over ACP.

A repository can carry Antigravity customizations of its own: `hooks.json`, `mcp_config.json`,
`plugins/`, `plugins.json`, `sidecars/`, `sidecars.json`, `agents.json`, and any `agents/*.md` or `agents/*/agent.md` whose
front matter names `hooks`, `plugins`, `mcpServers` or `agents` (or that Gram can't read as plain
`key:` lines), in `.agents`, or in `.agent`, `_agents`
or `_agent`, which Antigravity reads just the same. `agy acp` runs them with no trust prompt, in
every mode, whatever config folder it is given. So Gram won't open an Antigravity thread, or list
its models or past sessions, where the folder, a parent up to the outermost repository's root, or one of the
thread's extra folders holds one of them: the thread fails with that reason in the Inbox. Move
them aside or use another agent for that folder. Gram looks again before every turn and while
Antigravity works, and a file that appeared during the session (from a command, say) ends it with
the same reason. Allow all lets commands and edits under `.agents` through. The startup and turn checks
still apply. Auto and stricter review modes keep the approval check for those commands and edits.

When a desktop has no keyring sign-in and Gram falls back on the `GEMINI_API_KEY` in its
environment (below), the thread says so: it runs on that key and is billed to it.

On a local Mac or Linux machine with `/usr/bin/python3`, Antigravity can use Gram's
`read_saved_output` tool to read a long command result without a shell approval in Auto or
stricter modes. For example, `{"step":24,"search":"oxlint"}` finds lines containing that literal
text and `{"step":24,"tail":220}` returns the last 220 lines. Use `start` (one-based) and
`limit` for a range. Only the current conversation's saved output is available. Files must be at
most 4 MiB. Each response contains up to 300 lines and 16,384 characters of output, with line
numbers and a truncation flag. When the character limit cuts a tail short, Gram keeps the end
of the output. For a range or search it keeps the beginning. Shell commands still follow the
selected permission mode.

Antigravity keeps the conversation; Gram resumes it by id after a restart. Models and their
thinking levels come from the CLI, including its default. Check `agy models` for your account.
Choose **Gemini Helium** with `antigravity:gemini-helium` and set effort separately. Gemini Neon,
Gemini Carbon and Gemini Hydrogen keep `gemini-4-neon`, `gemini-4-carbon` and `gemini-4-hydrogen`.
Saved Argon choices use Carbon and the former Argon team uses the Carbon team.

A thread can be forked. Antigravity forks only a whole conversation, so a fork at an earlier reply,
or of a thread that has gone on since, starts a new session that is told the turns it kept.

Each turn reports its tokens, cached and thinking
tokens and the context it fills; Antigravity reports no price and no plan quota over ACP, so the
Usage page counts its tokens under its own name (Grok Build's and OpenCode's too) but shows no
limits or cost for it. Like Grok Build, it can't hand its session to another agent (a
thread moves to it or from it as a fresh session, under
[switching a thread's agent](#switching-a-threads-agent)), and runs on no gateway profile.

Antigravity can be a workspace's orchestrator or worker at every setting for pushes and merges. Where
the workspace or a host's decision policy asks before actions leave the machine, it needs Antigravity
1.6.0 or newer, and a joined machine whose Gram knows how to hold it. On the desktop and on joined machines
alike it runs on Gram's own config folder (above), drops environment variables that would point it
at another config or hand down permission grants, and refuses a folder's `.agents` customizations. It takes no message mid-turn: one the orchestrator sends while it
works waits for its next turn, and the orchestrator is told so. To move an orchestrator,
choose **Start fresh in Antigravity** in Settings → Workspaces → Models or choose a Gemini
model from the thread's model picker. The CLI must list a model on a signed-in session.
Moving to or from Antigravity starts a new session with the workspace handoff.
Digests that arrive
mid-turn wait for the next turn. Claude's idle compaction and automatic plan quota readings
are unavailable on Antigravity. A role's standing instructions reach
it through its system prompt: ACP's client system prompt (`append`) where the CLI advertises it,
else `_meta.antigravity.systemPrompt.append`. A sandbox that holds no
keyring sign-in runs it on the `GEMINI_API_KEY` in its environment: Gram signs in with that key
only once a session finds no sign-in, so a key you keep for other tools never replaces your plan.

Both ACP agents show, where the CLI sends them, the agent's plan checklist and its notices. These
only show: neither the plan nor a notice asks you anything or changes what runs unasked. A notice is quoted under the
agent's name ("Antigravity says: …"), with quote marks and control and direction characters taken
out, and never shown as an error, so it can't pass for one of Gram's own. Gram doesn't offer the
agent Markdown plans, so it sends its plan as a checklist. Gram keeps what it takes in within fixed
bounds ([`bounds.ts`](../packages/agents/src/acp/bounds.ts)), such as 100 plan items and 10 notices
a turn, and keeps none of an agent's message beyond what it shows; past a bound it drops the rest
with a log line. When the agent's process ends, its session ends with it: a call it was running
shows as failed, a message you had queued waits for the next session, and an agent that exits
cleanly between turns leaves the thread at rest rather than in error; an agent that sends a
single message of over 128 Mi characters is stopped, and the thread says why.

The thread's mode is the only one Gram goes by: when the agent moves itself to another mode of its
own, the thread says so and Gram puts it back in the thread's mode, at once and again before the
next turn if that didn't take. Gram corrects it up to 5 times a turn and stops the turn the next
time it leaves; a correction the agent doesn't answer in 10 seconds is given up, and the next turn
tries again. That includes an agent leaving Plan on its own: only you take a thread out of Plan,
by picking another mode.

Antigravity may ask you to fill in a form (ACP's form elicitation). It shows as a card titled
"Antigravity asks you to fill in a form", the agent's own words in a block of their own, read as
plain text, with control, direction and invisible characters and quote marks taken out as from a
notice, under a line saying Antigravity wrote it, not Gram. Gram's own step, which sends your
answers to Antigravity or declines its form, sits under that block beside its Send and Decline
buttons; Decline works before you fill anything in, and an answer the form doesn't take says why on
the card. A form whose words pass for that step (look-alike letters, or letters of another script
mixed into a word, included), or that names a field or choice Send, Decline or Continue, is
refused. Inboxes, notifications and the menu bar only open a form's card; it is answered there. The card's code loads apart from the rest
of the app, as a thread opens; if it can't be fetched, the card says so in its place and offers
to try again, and the form keeps waiting. What you type goes to the agent and is kept in the
thread's record of answers, as any answer is, so don't type passwords or keys into one. Only a person's own action answers it: you on the card in Gram,
or, where Gram is mounted in another app, a signed-in member who can reach the card. It is never an
approval: no orchestrator (`answer_worker`), hook or automation answers it, no mode does (Allow all
included), and it doesn't time out; the orchestrator's ledger lists it as a form, not a question.
A form still open when the turn ends or is interrupted, the session closes or the agent's process
ends is cancelled towards the agent, as is one asked outside a turn. Gram keeps at most 3 forms
open and asks at most 10 a turn, and refuses one of over 20 fields or 50 choices a field. Forms
aren't offered to Grok Build, to a session opened by a control plane or on a machine from before
forms, or to one that mustn't wait on you; links (URL elicitation) are never offered.

Source: [Antigravity adapter](../packages/agents/src/antigravity/index.ts),
[shared ACP harness](../packages/agents/src/acp/session.ts).

## GitHub Copilot

Gram no longer runs GitHub Copilot. A thread made on it stays readable, with its history and usage,
and refuses a new turn, saying so; move it to another agent to go on
([switching](#switching-a-threads-agent)). Gram deletes nothing of what Copilot kept: the
`copilot-owned-home` folder in Gram's data folder holds the sign-in made there and Copilot's own
session files, and `agents/copilot` its runtime. Delete both by hand, and revoke the sign-in in
[GitHub's settings, under Applications](https://github.com/settings/applications).

## Orchestration context

Digests count archived groups without listing their names. `list_workers` omits
archived workers, groups and their stage notes by default, including with
`detail: true`. Use `includeArchived: true` (or `state: ["archived"]`) to inspect
that history. Current questions, failures, blockers and PR changes stay visible.

The orchestrator writes to you with `message_user`: results, answers, and what needs you. What it
writes besides that, its calls, its digests and its messages to workers are its working notes. If a
digest told of a failure and it sent you nothing about it, its notes on that failure count as a
message. In a conversation from before orchestrators sent their messages, the closing words of each
turn count, less those after a digest that changed nothing for you. One rule decides, in
[sent-replies.ts](../packages/contracts/src/sent-replies.ts), for the simple view, the Inbox and the
companion.

The orchestrator's chat has no row of counts over it: what runs, what is in review
and what merged are the Work list's. What needs you is not repeated
there either: the sidebar's pill is the one count across every workspace, and each
workspace's line carries its own share as a badge. Hovering the pill says how much is
here and how much is in each other workspace, by kind, and clicking it opens the Inbox
on the newest ask here, or anywhere when nothing here asks. With the sidebar hidden,
the title bar's Inbox button wears the count instead. Opened from the title bar or ⌘⇧I, the Inbox returns to
the item you left, or to the newest of the kind you last looked at. When you come
back after merges or failures, **Since you left** is one quiet line over the chat:
click it for the time range and each pull request, or dismiss it for that absence,
and the line goes. The
subscription limit lives in the title bar only.

**Show activity** (the thread header's button, pressed while on; View in the title bar's "…" or a
pane's "…"; or ⌘⌥5) starts off in an orchestrator's chat and on in every other thread, and each keeps
your choice across launches. Off, every transcript is the conversation: what was
said, the plan, questions, approvals, errors, images (attached ones, and the screenshots and pictures
a tool call returned, as thumbnails) and the pages and files it published. It leaves out the agent's
tool calls, commands and reasoning, and what Gram writes around the conversation: the orchestrator's
digests, review monitor notices, a turn's changed-files card, recaps and catch-ups, compaction,
restart, undo and wait markers, monitor and dream reports, handoffs, and the strip of running
subagents. A running turn shows one "Working" line with its time. On, all of it shows as it happens.
Subagents started one after another stand behind one closed bar, "4 subagents · 2 running", which opens to list their cards under it. More than one thing running folds into one line above the composer in the same way.
Questions, approvals and failures always show. Finding something left out with ⌘F turns it on. Turning it on or off keeps your place in the conversation. It only changes the view: the orchestrator still receives every digest, and the trace and the side panels always show the work.
A page that embeds a thread can ask for less still, only what the agent sent the person
([`ShellThread`'s `view`](EMBEDDED_WEB_APP.md)).

### Playbooks

Three playbooks hold the examples and recovery recipes that the tool descriptions leave
out: [Deliver a pull request](orchestration/playbooks/deliver-a-pull-request.md),
[Coordinate workers and wakes](orchestration/playbooks/coordinate-workers-and-wakes.md)
and [Mock first](orchestration/playbooks/mock-first.md). An agent reads one with the
`read_playbook` tool, which isn't loaded up front where the client has tool search.
Each role is offered only its own: every thread gets the pull request playbook, and
orchestrators and workers get all three. The role prompts say when to read each, and
Codex's prompts name `read_playbook` among the tools to search for. The tools keep their
own purpose, rules, effects and approvals. The files are reviewed here and ship with the
release, beside the server bundle. Native Skills over MCP waits for client support in the
Agent SDK and Codex.

A tool's listed input schema leaves out what its `run` never takes: the `"Infinity"`,
`"-Infinity"` and `"NaN"` strings Effect lists beside a number, an integer's safe-integer
bounds, and `additionalProperties: true`, which is JSON Schema's default. Run still
decodes each call with the tool's full schema.

### Prompt budget

What a role costs at open is held by `packages/server/src/orchestration/prompt-budget.test.ts`,
measured as sessions load it. Claude Code loads the core tools (`CORE_APP_TOOLS`) in full and
lists every other Gram tool by name, fetching it through tool search; Codex keeps every MCP tool
behind its `tool_search`. So each role has an **up-front** cap: its longest prompt, the core
tools and one name line per deferred tool. That cap holds the cost of opening a session, which
role prompt lines and core tools share. A **per-tool** cap holds any one tool's definition, which
a session pays when it fetches it, so a deferred tool's description can grow without cutting a
role prompt. A **tool-count** cap and a **core** cap (how many tools load up front, and their
size) keep the core set from growing unnoticed or at the prompt's expense. `message_user` is in
the core set but bound only for an orchestrator or a thread that sends its answers, so its size has a
cap of its own and no other thread pays for it. Where nothing is
deferred (OpenCode, Grok, Antigravity, and Claude with tool search off), a loose **full** ceiling
holds the prompt and every tool in full. A failure names the role, the measure, how far over it
is and what counts toward it. Raise a cap only on purpose, in the change that needs the room.

Workers may add `evidence: { headSha, gate, pr?, nextStep }` to `report`. These
bounded, worker-authored claims appear in full before the prose excerpt and in
compact ledger rows; they do not qualify a server merge gate. The SHA accepts
7–64 hexadecimal characters, gate text up to 160 characters, PR text up to 200,
and next step up to 240. Evidence is optional.

A worker that yields to an armed PR monitor, merge intent, workflow-run monitor
or scheduled wake is deliberately waiting. It does not get an unreported-stop
flag; foreground tools that stall and actual failures still surface.

Advisory changed-file overlap exclusions are workspace-specific:
`OrchestratorCharter.overlapIgnorePaths`, accepted by `orchestrator.setCharter`,
is a replacement list of exact repository-relative paths or basenames matched at
any depth. Omit it for the neutral lockfile defaults; use `[]` to exclude nothing.
For example, `["package.json", "config/tests.ts"]` excludes those paths and
re-enables lockfile overlap advice. This affects advisory overlap only, not Git
conflict detection, file counts or merge checks. Configure each workspace to suit
its repositories; no project-specific files are excluded by default.

## Permission modes by harness

The composer's modes mean the same thing on both harnesses: **Ask** asks before each edit and
command, **Allow edits** asks only before commands, **Plan** reads and plans, **Auto** lets the
agent's own reviewer decide and asks you only when it can't, and **Allow all** lets local commands and edits run
without Gram's approval cards on your own machine and on remote machines. This includes agent
settings and credential paths. Workspace outward gates, Gram tool approvals, questions, plan
review and organisation policy still apply. Each CLI can also enforce its own restrictions.

Leaving Allow all does not roll back changes the agent made. In particular, changes to
Antigravity or Grok configuration can affect the running agent until its next start.
Grok threads share a configuration folder, so changes can affect other running threads too.

| Mode                   | Claude Code                                                            | Codex                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Ask, Allow edits, Plan | Claude Code's own mode                                                 | `on-request` approvals in the `workspace-write` sandbox (no network); you review each request                                      |
| Auto                   | Claude Code's auto mode: its classifier decides each permission prompt | `on-request` in the sandbox with `approvals_reviewer = "auto_review"`, a Codex reviewer agent that approves or denies each request |
| Allow all              | `bypassPermissions`                                                    | `never` with `danger-full-access`; under the outward gate `untrusted`, so Gram sees every command                                  |

**Codex's Auto** needs Codex 0.166.0 or newer, your own Codex login rather than a gateway profile
(nobody has checked that the reviewer's own model resolves through a gateway), and a thread with no
outward gate: a plain thread, or an orchestrator or worker with pushes and merges set to Allow. Its reviewer answers in your place, so a request it
decides never becomes a card. A denial goes back to the agent, which tries a safer way or says
what stayed blocked, and the thread shows the denial and the reviewer's reason as a notice. So
does a review that timed out, whose action didn't run. Under Ask first and Ask before merging the reviewer
would answer the outward gate's push or merge for you, so there, and on an older Codex, `auto` is
not Codex's Auto. Orchestrators and workers whose mode would be `auto` start in Allow all instead,
where the gate still asks, as before. A thread switched to `auto` there runs and shows `default`
(Ask). An orchestrator or worker that reopens where Codex has no Auto, after autonomy is lowered,
after a restart onto an older Codex or on a joined machine with one, is moved to Allow all again on
each reopen. On Codex 0.166.0 or newer, and under the gate on any version, every other mode names
you as Codex's reviewer, whatever your Codex config says.

**How long a Gram tool waits for you in Codex.** A Gram tool that asks you first waits up to a day
for your answer, where Codex alone would give up after five minutes. A Gram tool that runs for five
minutes without asking anybody is ended, and an answer starts those five minutes again. A joined
machine needs a gram-host with this change for the longer wait.

**What a Codex worker at Allow does differently.** Before Codex's Auto, such a worker ran in Allow all:
`danger-full-access`, no sandbox. In Auto it runs in the `workspace-write` sandbox with the network
off, and what the sandbox blocks becomes an escalation for the reviewer. Measured on Codex 0.167.0
in a throwaway worktree, with Gram's exact settings, on 2026-11-10:

| Step                                  | Sandbox                                            | Result                         |
| ------------------------------------- | -------------------------------------------------- | ------------------------------ |
| `git commit` in a worktree            | blocked (`Operation not permitted` on the git dir) | escalated, approved, committed |
| `git push -u origin HEAD`             | ran inside the sandbox                             | pushed                         |
| `gh pr view`                          | blocked (no connection to `api.github.com`)        | escalated, approved            |
| `bun install --frozen-lockfile`       | blocked (`EPERM` on its temporary directory)       | escalated, approved, installed |
| `bunx vitest run` on one focused file | ran inside the sandbox                             | passed                         |

So routine work goes through, at the cost of one review per blocked command. Gram's own tools,
`local_check` and `merge_when_ready` included, are unaffected. The reviewer is told to deny
irreversible actions it can't see the user authorized, so a force push, a branch deletion or a
`gh pr merge` may still be denied, and Gram has no way yet to overrule a denial: the worker can
only work around it or report it. For workers that must never wait on a review, set the
workspace's worker mode to Allow all in Settings → Workspaces, which restores the old behaviour.

**Claude Code's Auto** routes most permission prompts to its classifier, including commands its
shell parser can't analyze, such as zsh expansion flags. A dangerous removal (`rm` of a system,
home or workspace directory, or of a target it can't resolve) is never the classifier's to allow.
Where nobody can be shown a dialog, as in Gram's sessions, Claude Code denies it and tells the agent
not to work around it. This is read from Claude Code 2.1.319, not measured live.

## Switching a thread's agent

A thread started in Claude Code can carry on in Codex, or the reverse, without starting a new
thread. The thread keeps its title, worktree, branch, plan, waits and wakes; only its agent, model
and session change. The new agent starts a fresh session and gets a handoff from Gram, so it
knows what happened without the old agent's memory of it.

Switching is offered only when the other agent's CLI is installed. With one CLI, nothing new
shows.

A thread can also move to OpenCode, Grok Build or Antigravity, or from one of them to any other
agent, once that agent lists models here (the launch checks don't look for their CLIs, so their
model list is how Gram knows they are installed). Those agents can't take over or hand over a
session, so the move is a fresh session instead: **Start fresh in Antigravity…** opens a new
session on it in the same thread, which reads Gram's facts about the thread and its recent turns
(about 24k tokens, tool calls one line each, as a switch's) before your next message. There is no
note from the old agent. The thread keeps its mode, title, worktree, branch, plan, waits and wakes, and a
divider such as **Continued in Antigravity · Gemini Hydrogen · 14:02** marks the move; its hover
names the agent and model before. A worker or orchestrator is offered only the agents admitted to
its role, and the server refuses any other.

### Where to switch

- **The choices chip.** Under Model, each agent's models sit under its mark and name; every other
  agent's follow the current agent's, headed "Continue in Codex: new session with a handoff" (or
  "Start fresh in Antigravity: new session with the recent turns"). Each
  ends in "…": picking one opens the confirm sheet and changes nothing by itself. When the thread
  can't move now, the heading reads "Continue in Codex" with why on a line under it, and the rows
  are greyed; when Codex lists no models, the heading and its reason stand alone.
- **The thread menu.** "…" → Thread → **Continue in Codex…** (or **Continue in Claude Code…**):
  one entry, for Claude Code's or Codex's other, else the first agent offered. The other agents
  are in the chip.
- **The orchestrator.** Its "…" menu has the same item, and so does Settings → Workspaces →
  Models, beside "Current orchestrator". The chip's group isn't offered on the orchestrator.

All three open the same sheet. It shows the target model and effort (up to High), one line on
what carries over, one on what doesn't, and **Ask Claude for a handoff note first**, ticked. The
sheet preselects the target's model for the tier the current model fills, otherwise the target's
default, and keeps the current effort where the target offers it. A greyed entry says why under
it: in the menu below the item, in the chip under the agent's heading.

### What carries over

The new session's first input is the handoff. Gram fences it as material from the thread, never
instructions, and it holds:

- **A note from the old agent.** Gram asks the old session for one last short turn: the goal,
  what's done, what's in progress, decisions and why, what's next, and traps. The note is capped at
  4,000 characters. Untick the box to skip it.
- **Gram's facts**, from Gram's own state rather than a model: the title and opening request, or
  a worker's brief; the plan and open asks; the worktree path, branch, HEAD and whether the tree
  is dirty; and a bound pull request with its checks, reviews, merge intent and monitors.
- **Recent turns** as text: your messages and the agent's replies, with each tool call cut to one
  line (such as `Bash: bun test foo`) and no output. The budget is about 12k tokens, the first
  request and the latest exchange first.

The new agent answers the handoff in one line and does no work in that turn. Messages you queue
during a switch wait and go to the new session after it.

What doesn't carry over: the old agent's tool output, its reasoning and its prompt cache. The
first real reply is slower, and the switch costs a full read on the other subscription, plus the
note turn on the old one. Switch at a natural break.

In the transcript a divider reads, for example, **Continued in Codex · GPT-6.1-Sol · 14:02**. Its
hover names the previous agent, model and session. Its chevron opens **What Codex was given**,
read only: the note and who wrote it, then Gram's facts. Rewind and fork stop at the divider.

The orchestrator's switch also flushes memory first, as before, and its note comes from that same
turn. The new orchestrator boots as usual from its role, memory, the charter and the ledger, and
gets the note plus your last 4 exchanges with it (about 4k tokens). Workers keep their own agents,
and the pick becomes the workspace's orchestrator model. Under the recommended setup that slot then
shows as yours, and **Follow recommended** puts it back.

### When the old agent is out of usage

When the old agent's own usage report says it is out of usage, or its last turn failed, it can't
write a note. The sheet says so in place of the checkbox, for example: "Claude is out of usage
until 15:00, so Codex's first turn writes the note from the transcript and does no other work."

In this limit mode Gram skips the note turn and sends about 24k tokens of recent turns instead of
12k (8k for the orchestrator). The new agent's first turn reads the handoff and the worktree and
replies with the note, before any work. That reply is stored as the note on the divider, under a
muted line such as "Claude was out of usage · this turn writes the note, no work". Queued
messages wait until that turn ends. Gram reads usage only from the agent's own report, never from
credentials.

### When a switch is refused

Gram refuses these on the server, and greys the entry with the same words where it can tell
beforehand:

| When                                                    | What you see                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| A turn is running or starting, or a switch is under way | "Wait for this turn to finish, or stop it, then switch."                                                                  |
| An approval, question or plan waits on you              | "Answer the open approval first. It can't move to Codex."                                                                 |
| The old agent still runs background work                | "Claude still has background work running."                                                                               |
| The other CLI isn't installed                           | Nothing is offered                                                                                                        |
| The other agent lists no models here                    | "Codex isn't available here, so this thread can't move to it.", or why its listing failed                                 |
| The other CLI is signed out                             | "Sign in to Codex in Settings → Agents."                                                                                  |
| A gateway profile on the thread                         | "Switching uses the CLI's own sign-in; it doesn't move gateway accounts."                                                 |
| The thread's session runs on a joined machine           | "Codex can't run on this thread's machine yet."                                                                           |
| A fork that hasn't sent yet                             | "Send once in this fork first."                                                                                           |
| An archived thread                                      | "Unarchive this thread before switching it."                                                                              |
| The worktree is busy                                    | "This thread's worktree is in use. Try again in a moment."                                                                |
| Plan mode the target can't keep                         | "The selected harness cannot preserve this session's Plan mode. Finish the plan in the current session before switching." |
| An effort above High                                    | "A switch runs at High effort at most. Pick High or lower."                                                               |
| A workspace approval gate the target can't keep         | The gate's own refusal, naming the mode                                                                                   |
| Windows                                                 | Nothing is offered                                                                                                        |

Plan mode, effort, the gate and a busy worktree show in the sheet after **Continue**, since only
the server knows them. A thread at its usage limit is never refused: that is limit mode. The
orchestrator's entry isn't greyed for a running turn or an open question, because its memory
checkpoint waits for them.

### Permission modes

The mode carries over through each agent's own mapping (see
[permission modes by harness](#permission-modes-by-harness)). The sheet names a change before you
confirm, and says nothing when the mode stays the same.

- **Claude Code to Codex.** Auto stays Auto on Codex 0.166.0 or newer with no outward gate. On an
  older Codex, a plain thread runs in Ask ("Codex runs this thread in Ask. Its Auto needs Codex
  0.166 or newer."), and a worker or orchestrator runs in Allow all. Under Ask first or Ask before merging a
  worker or orchestrator runs in Allow all, where the gate still asks, so Codex's reviewer never
  answers a push or merge for you.
- **Codex to Claude Code.** Every mode carries over as it is.

### Workers

A switched worker keeps everything bound to it: its pull request, monitors, merge when ready,
dependencies, wakes, waits, plan, merge freezes and local checks. The sheet says so: "Its PR, merge
when ready and checks stay with this worker, and its orchestrator is told." The orchestrator still
directs the worker, and its next digest says it "continues in Codex (the user switched it)". Only
you can switch a worker: the orchestrator's `set_thread_model` keeps refusing a change of agent.

### Switching back

Switching back is another handoff to a fresh session, never a resume of the old one. It carries
the new note, the earlier note and the turns since the last divider. The sheet preselects the
tier's model, which may not be the model the thread started on. The old session is stopped, and
Gram never deletes the CLI's own files for it.

### Limits

- Not on joined machines: they run Claude Code and Codex sessions, but don't hand one between
  agents yet.
- Not with gateway profiles on either side: a switch uses the CLI's own sign-in.
- Not on Windows, where Gram can't yet stop a session cleanly for a switch.
- Only you switch a worker; the orchestrator can't.
- The recent-turns budget is fixed, since neither CLI reports its context window to Gram yet.
- Limit mode has been tested only with synthetic usage reports, not with an account that ran out.

Source: [agent switch](../packages/server/src/runtime/agent-switch.ts),
[the sheet's words](../apps/web/src/thread/agent-switch-model.ts).

## Side chats

A side chat asks about a thread while its agent works (the right panel's Side chat tab, ⌘⌥A, or
"Ask in side chat" on selected text). The agent sees none of it until the person adds an answer to
the thread, where it waits in the composer as a quoted note.

- **Its own session.** The question goes to a session forked from the thread's at the last turn it
  finished, told in words what happened since. When the fork can't be opened, a fresh session gets
  the recent conversation as text. The session closes 5 minutes after an answer, and the next
  question resumes it.
- **Read-only.** Claude Code gets Read, Grep and Glob, and every other call is refused before it
  runs. Codex runs in its own read-only sandbox with web search off. Neither gets Gram's tools, an
  MCP server or the browser. Your own Claude hooks still run.
- **One a thread**, shared by whoever sees the thread. A second question waits for the first to be
  answered or stopped. Clear forgets it, and deletes the agent's session file on this computer; on a
  joined machine that file stays.
- **Where it works:** Claude Code and Codex. A joined machine needs a gram-host that names
  `read-only-sessions`. A thread that moved to a server is asked about there.
- **Cost:** the first question reads the whole conversation again. Its usage counts on the
  account, not in the thread's own figures.

## App-tool approval results

Ask first and Ask before merging workspaces can run Codex orchestrators and workers on your
ChatGPT login. Gram prepares `codex-owned-home` under its data directory, with
`auth.json` symlinked to your CLI's `$CODEX_HOME/auth.json` (or `~/.codex/auth.json`).
Gram never reads or copies that file; the CLI owns login and token refresh. A login
stored only in a keyring, a missing file or a failed symlink/preparation refuses
this route. Run `codex login` with file-based credential storage and retry.

This home carries selected model preferences, MCP configuration and skill settings
from your config, with private file permissions. Provider/profile, permission,
project-trust, hook and plugin settings and user rules are excluded. Native gated
threads use the ChatGPT provider, file auth and Gram's approval policy. Gateway
profiles keep their separate home and credentials. Plain native chats keep using
your own CLI home.

A machine with no ChatGPT login whose Codex runs on its own provider (an embedding
platform's gateway) gets the same gated home with that provider in ChatGPT's place:
its config's `model_provider` names a provider the same file defines with
`requires_openai_auth = false`. Gram writes that provider afresh from a fixed list of
keys: its name, base URL (no credentials or query in it), wire API, retry and timeout
settings, and the names of the variables its credentials are in (`env_key`,
`env_http_headers`, each `^[A-Z_][A-Z0-9_]*$`). Nothing else from the table is read or
written: no inline token, literal headers or query parameters, and no auth command. A
value it won't write keeps the provider from being used. Only the named variables pass
the gated home's key scrub. The home holds no `auth.json`: Gram never links or removes
one there, and anything at that path refuses the start and is left as it is. The
approval policy, exec-policy backstop and prompt rules are the same. With an
`auth.json` in the user's home, the ChatGPT home is used as before.

Before a gated thread starts, resumes or forks, Gram installs prompt rules in its
owned home. These outrank existing allow rules, including repo `.codex/rules`.
Gram's command matcher then raises a once-only card for the outward commands the
workspace's autonomy asks about; approving one never creates an allow rule.
Ask first asks before ordinary pushes; Ask before merging permits them but still asks
before force pushes, merges and other irreversible commands. Modes that cannot
ask remain refused. This is an accident gate over recognized command spellings,
not protection against arbitrary scripts or a hostile agent.

Sessions stay in the home where their provider history was created. A plain session
in your own Codex home cannot be resumed under the gate: start a fresh gated session
instead. Preparation and mode checks run before admission,
and preparation/rule installation failures still stop thread startup.

Gram's app-tool approvals are separate from a CLI's native permissions. Full Auto
waives an own-worker merge card only after verifying the held workspace worktree
and branch; following a PR or checkout grants no ownership. When that check fails
at Allow, `merge_when_ready`, `set_auto_merge` and `local_check` refuse to the calling
agent with the reason and repair steps, without asking you. The agent fixes the
worktree or PR and calls again; for another thread's claim, its orchestrator should
merge on the thread that holds it. Unreadable or uncertain state stays blocked and
can be retried. Ask first and Ask before merging keep their approval cards. Explicitly name a
follow-on PR when the thread still binds an older main PR. Root pauses, user/worker
holds, scoped approval provenance and current-head merge checks remain authoritative.

A pending app-tool approval is cancelled when its turn or session ends, Stop runs,
or the runtime's retry deadline expires. This denies execution without asserting
that the user rejected it. A user-decline result requires an explicit approval
response. Unknown denial provenance stays unknown. MCP refusals can carry bounded
server-owned resolution metadata, and diagnostics record request/resolve IDs and
origin/reason without prompt or card bodies. A generic decline alone cannot
establish a user decision.

Diagnostic lookup/logging is best effort and cannot hold a captured approval waiter.
Receipt permission mode is a request-creation snapshot. An app card left stored by
failed withdrawal keeps its server-owned response route; late answers are refused
until successful cleanup. These origin markers are transient. On restart, mandatory
stale-request cleanup either removes old cards or refuses runtime startup. Native
approval routing resumes for genuine new cards after successful cleanup. Captured
withdrawal and decision completion are protected from interruption; subsequent
status restoration, queued delivery and provider I/O remain cancellable. Cancelling
that later work preserves the completed approval decision and releases the lock.

Orchestrators and plain threads can change Gram's settings by chat with
`settings_propose`. Every change waits for the user's own approval on a card in the
thread, which shows each setting before → after. That card is raised at every
autonomy level, `full` included, and in every permission mode. Workers can read
settings with `settings_read`, but they can't propose changes. Pausing and resuming,
default permission modes, connectors, credentials, gateways, folders and consent
switches are refused even with approval.

Any agent, an orchestrator, a worker or a plain thread, can propose an MCP server with
`mcp_server_propose`. The card shows everything that would be written: a remote server's URL
and host, or a local server's command line and env as written, under a line saying it runs a
program on this machine; then the scope (user, or the repo's `.mcp.json`) and each agent with
where it goes. Only on approval does Gram add it, through Settings → Connectors' own path
(`claude mcp add-json`, and Codex's own config write, which Gram's Codex home copies). As with
adding a server directly, only Gram on this computer can approve it: a paired browser sees the
card and may decline it, but its approval is refused. A proposal
carrying a credential (a secret-looking env var, header, argument or URL) is refused: you add
those by hand. A name in use is refused unless the agent asks to replace it, and the card then
shows both. A remote server that needs a sign-in is signed in from the agent:
`/mcp` → Authenticate in Claude Code, `codex mcp login <name>` in Codex. A server that a platform runs
doesn't offer it (docs/EMBEDDING.md, "Settings supplied from outside").

Settings → Connectors starts with the servers Gram gives every agent it runs on this computer:
Claude Code, Codex, Antigravity, Grok Build and OpenCode, without writing any agent's own config
(design). Paste a server's URL or command and press Enter: what
it adds, a program's whole command line included, shows under the field first. Each server's
row says which agents get it, and its menu switches agents off one by one or all at once. A
server that needs a key or a sign-in can't be shared yet: the field says so and offers the
per-agent form instead. A server an agent already has can be shared with "Use for every agent".
The workspace's Connectors filter and an orchestrator's connectors apply to them as to any
server, an agent's own server of the same name wins, and agents on other machines get none.
Only the list as you last saved it here reaches an agent: one changed outside Gram waits for
you to confirm it.

Below it, "In each agent's own config" reads each agent's own MCP config afresh, one column per
agent: Claude Code's scopes, Codex's `config.toml`, and Antigravity's
`~/.gemini/config/mcp_config.json` (it has no per-project file). Gram stores none of them and
writes one only when you add, remove or copy a server there. A write to Antigravity's file
adds or removes that one entry and leaves every other character of the file as it was. It never
adds over a server of the same name, and leaves the file untouched when it can't parse it (a blank
one included), when it is a link, or when it changed since Gram read it. Gram's Antigravity threads don't load that file (see [Antigravity](#antigravity)),
so its column is for `agy` outside Gram: "Use for every agent" is how one of its servers reaches
Gram's threads. Antigravity signs in to its servers itself and doesn't say whether it has, so its
column shows no sign-in state. Below the table's own width for one column per agent, each row
stacks its agents' cells under the server's name.

They can also set up workspaces by chat. `workspace_list` shows the workspaces with
their projects and settings. `workspace_create` proposes a new workspace: its name,
its projects by absolute path, the home project, autonomy, worker mode and charter
settings. `workspace_update` proposes adding or removing projects, another home, a
new name, autonomy, worker mode or charter settings. Each project path must be an
existing git repository's top folder, named by its real path: a path through a link
is refused, with the real folder to use instead. One Gram doesn't know yet is
registered as a project when the user approves. The approval grants that folder,
whatever it holds later. Each call shows the user one card with the whole
workspace, or the whole change before → after, and nothing changes until they approve
it. An approved change is applied whole or not at all: if the workspace changed, or a new
folder stopped being a repository, while the card waited, nothing changes. These cards are never answered by Full Auto, Allow all
or an earlier approval. An orchestrator may propose changes only to its own
workspace; workers get none of these tools. See
settings by chat.

## Orchestration tool inputs

Use `message` for cross-thread messages (`send_message`, `message_orchestrator`,
`broadcast_message`), `file` for a memory file, and `content` for memory writes,
appends and the body of `wait_on_user`. `text`, `path` and `body` are accepted as
aliases; message tools also accept `content`, and memory writes/appends accept
`text` or `message`. `set_thread_effort` uses `effort`, with `variant` as an alias.
Domain fields such as `brief`, `question`, `answer`, `summary`, `note`, `copy`,
`old` and `new` keep their distinct meanings. Different values supplied through
aliases are refused before approval or execution. Results name memory files `path`.

Report `evidence {headSha, gate, pr, nextStep}`, `list_workers.includeArchived`
(which covers archived groups too) and the charter's `overlapIgnorePaths` are
exceptions to the message/file/content convention and have no aliases.

Tool schemas expose existing character and item limits. A length refusal names
the field (including a nested option), its limit and the actual length. Filesystem
byte caps, combined memory size and current-state limits still apply at execution;
a string's character count alone cannot express those constraints.

Clear a merge hold with `merge_when_ready({hold: null})`; empty or whitespace-only
holds also clear it. The result includes `hold: null` and `note: "no hold"`.
Clearing only the hold keeps PR dependencies; the existing `release: true` also
releases the intent's explicit `after` list. A worker cannot clear its
orchestrator's hold through any spelling.

`manage_held_spawn` accepts the `held-…` brief `id` returned by `spawn_worker`,
with `action: "cancel"` or `action: "retarget"` and a configured worker `model`.
Only its current owning orchestrator can act. Cancellation removes the pending
brief. Retargeting keeps its brief, plan and retry identity, rechecks provider
limits and starts through ordinary admission when limits, slots and user pauses
allow. `stop_thread` and `set_thread_model` operate on threads that have started.

Each session start and digest lists subscription usage for the orchestrator and its worker
roster, ordered by the highest percentage used in each pool, with incomplete pools last.
`list_workers` gives the details in `budget.limits`. Each window has an `agent`, a `window`,
and `models` set to `"agent"` for a login-wide limit or an array of worker roster IDs.
`readAt` and `resetsAt` are epoch milliseconds when known. A reading an hour old is
`stale` for planning even if its reset is later. Missing or expired readings are
`unknown`. Current readings have `usedPct`. Stale readings retain `lastUsedPct` and `ageHours`. A successful `spawn_worker` includes a `usageNote`
at 85% used (or a lower workspace pause threshold) or when a relevant reading is missing or stale.

Claude and Codex can report five-hour and weekly windows. Claude can also report weekly
Opus and Sonnet shares. Codex credits appear when reported. Antigravity has separate
`gemini` and `3p` (Claude/GPT) pools. The latter spends no Claude Code or Codex quota.
The title bar popover lists the extra family and third-party readings separately. They are advisory. Gemini holds apply only to
Gemini workers on Antigravity. Gateway profiles use their
own accounts.

A `priority: "low"` brief is held, not spawned, when its agent refuses turns at a subscription
limit or the limit stands at the user's pause threshold; a share alone, even a full window, never
holds it, since credits can carry on past it. A digest tells the orchestrator when a held brief
starts. A recent auth, model-unavailable or network failure before any output holds spawns on that
model at either priority: the result names the failure, its time and the models clear of it, and
output on the model clears it, or one held worker probes after ten minutes. A retry with the held
brief's `clientRequestId` returns that brief; one without it holds a second copy.

### Worker brief footer

A workspace may keep a **worker brief footer** (Settings → Workspaces → the workspace →
Models). It is empty by default. When set, Gram appends it to every worker brief spawned in that
workspace, including a worker the user starts directly, after a `---` line saying it is the
workspace's standing instructions set by the user. The user's own words attached with
`userMessages` still come last, under their own line. The orchestrator's charter quotes the
footer and tells it not to repeat it, and an open session is told in its next digest when the
footer changes. Settings by chat can set it with the usual approval card.

### Offering another worker model at a limit

The workspace setting **Offer another model** (`routeAtLimit`) is on for a new workspace and off
for one made before new workspaces started with it. While it is off, nothing changes. When it is on, Gram still never swaps a model on its own. It never reads a meter
percentage either: it follows what actually stops a spawn.

- **A spawn whose account is at its limit.** The CLI refused turns on it. A share, even a full
  window, never counts, since credits can carry on past it. Nothing
  is spawned. `spawn_worker` returns `routeOffer: true` with the roster's other models that are
  clear of the limit, each with the user's note (`alternatives`). The orchestrator calls again
  with the `model` whose note fits the brief, or with `atLimit: "stay"` to go ahead as before.
- **A brief the hold gate held.** The `held` result also carries `alternatives`, so the
  orchestrator can move it with `manage_held_spawn` `retarget`.
- **A spawn the pause gate refused.** The refusal becomes a route offer. It stands as a refusal
  when no model is clear.

A model counts as clear when it runs through a gateway profile, or when its agent's login is
neither at its limit nor paused by the user. Other models on the same login are never offered,
because they share its limit. The orchestrator is told to respect notes that rule work out, such
as "never UI". A spawn that goes ahead returns `model`, the model the worker runs on. What makes
the hold and pause gates fire is owned by the limit-wait work, not by this setting.

### Other worker models

The workspace setting **Use other models** (`otherWorkerModels`, under the roster in Settings →
Workspaces → Models) is on for a new workspace and off for one made before it existed. While it is
off, the roster is the whole allow-list, and a spawn or a model switch on anything else is refused
with a refusal that names the setting. While it is on, the roster stays the preferred models: the
orchestrator picks by their notes first, and goes beyond them only when none fits the work or a
council needs a model they lack. It names such a model as `agent:model`, and says which and why.

- **Which models.** One the harness lists on your own login, or one on a gateway profile a roster
  entry of that harness already runs on. Never a profile no entry uses, so gateways stay opt-in.
- **How it runs.** At Standard speed, and at high effort or below: `spawn_worker` runs an effort
  asked above high at high and says so, and `set_thread_model` refuses a switch at Fast or above
  high. `manage_held_spawn` `retarget` follows the same rule.
- **Where the rule is told.** In the charter lines of the orchestrator's boot digest, and in its
  next digest when you turn the setting on or off. Settings by chat sets it with the usual card.

### Watching the default branch after merges

Gram's merges don't wait on one another: there is no merge queue, and no rule that a branch be up
to date with its base. So two pull requests that are each green can still break the default branch
together. The workspace setting **Watch the default branch** (`watchDefaultBranch`) is
on for a new workspace and off for one made before new workspaces started with it. When it is on, Gram reads the Actions runs of each workspace repo's default branch
every five minutes, paced to the background share of the GitHub allowance.

- **Red.** When the newest decided commit has a failed run, the orchestrator's next digest names
  the failed runs and the pull requests merged since the branch was last green, each with the
  worker that owned it. A commit is told once, across restarts too.
- **Green again.** When a branch it was told was red is green again, it is told that too.

Gram only tells. The charter line says what to do: don't hold other merges, have a worker rerun
the failed jobs once (a pass means a flaky test), and when one pull request is named, have a
worker open a revert pull request and merge it with `merge_when_ready`, then have its owner re-land
the change with a fix. With several, a worker bisects them first. When merged pull requests in other repos depend on the culprit (`depends_on`, or a version pinned to it), those are reverted first, in reverse order of merging. Reverting a merge someone else
made is the user's call. Every step runs under the workspace's own autonomy and merge rules.
Settings by chat can turn it on with the usual approval card.

When a worker's own pull request merges, Gram also looks up every other live worker's open pull
request in that repo at once, so a conflict the merge made shows within seconds, and it tells
each worker whose changes share a file with the merged one to bring the new base in, even when git
reports no conflict.

## Project local merge checks

A solo workspace can use a local check for each project. It is **off by default**:
with neither profile nor command, `merge_when_ready` uses its other policies, including CI and GitHub
rules. Its result, `pr_status`, merge notice and workspace ledger explicitly say
“no local check configured for <project>” and “local gate OFF”; this is not a passed
check. When CI on the head has reported no checks, or is failing, `merge_when_ready`'s result
also carries a `gateWarning`: the merge can't fire as things stand, and how to configure a local
check. Without a local check, absent CI never clears the gate, and a local check never stands in
for failing CI.

Read the current project's settings with `settings_read`. Ask the orchestrator or
a plain thread to propose these keys through `settings_propose`; the user must
approve the before → after card every time, including in Full Auto:

| Key                            | Value                                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `project.localCheck.command`   | Shell command to check the merged source, for example `make test`; unset, blank or `null` disables it.                              |
| `project.localCheck.setup`     | Optional setup. Use a shell command such as `make deps` or `{ "source": "repository" }` for the committed hook. `null` clears it.   |
| `project.localCheck.timeoutMs` | Whole milliseconds for setup and check together, from 1 to 86,400,000; default 5,400,000 (90 minutes). `null` restores the default. |

Omit `projectId` to select the thread's project, or name a project in the thread's
workspace by id or name. A proposal changes one project, one workspace, or app
settings separately. Workers can read the settings but cannot propose them. There
is no settings UI field yet. Shell commands are single lines of at most 16,384 characters;
control and invisible formatting characters are refused. Keep longer or multiline
workflows in a repository script.

The approved commands execute repository code on your machine, under `/bin/sh`,
with the user's resolved login-shell PATH. Gram first creates an isolated checkout
of the exact PR head merged onto the exact current base. Setup and check run in
that checkout as separate process invocations; setup must exit zero before the check
starts, and the check must also exit zero. Environment exports from setup do not
carry to the check. Both share one timeout, and their output is kept in the same log. Put toolchain/version checks in your own command when
needed. A failed command, timeout or merge conflict blocks local qualification.
Changing the command, setup or timeout invalidates previous passes. Head/base pins,
GitHub restrictions, review policy, holds, ownership and pauses still apply.

When setup uses `{ "source": "repository" }`, Gram resolves the same
[worktree setup hook](#worktree-setup-and-resume-hooks) from the exact merged tree. Gram
asks for hook consent on that machine and runs the approved hook with the earlier of
its 20-minute cap or the check deadline. The hook must pass before the check command
starts. For a selected-source check, the hook must be in the approved selection. A missing,
refused or failed hook leaves the check unqualified. A passing result records the hook fingerprint. Existing shell setup values keep their behavior.
An unset value leaves the check without setup. Worker setup results and hosted caches
cannot stand in for a check's setup.

The complete stored configuration is pinned through the write/audit transaction;
a stale approval writes neither. An unreadable stored gate remains unavailable
local evidence, with a repair card describing its complete replacement and
effective timeout; private malformed contents stay hidden. Qualifying GitHub CI is
the alternative under the merge policy.

### How the gate runs

`merge_when_ready` runs the check when a passing check is all a merge lacks; `local_check` starts
it early for a worker's own bound PR. Either runs the head's code on this machine only for the
thread's own PR (open, not from a fork, opened by the account `gh` runs as, with that exact head
checked out in a worktree the thread holds here; a bot's PR gets CI alone) or for the exact head the
user approved merging; any other head waits for CI. Gram fetches the pinned head and base into its own bare
repository (hashing objects again and ignoring agent-writable config, attributes, hooks,
replace refs and grafts), merges them and creates a fresh checkout with an unpredictable name.
A stored pass is specific to the project, command, setup, timeout, exact head and base, and
merged tree: a moved base invalidates it even when the merged tree is identical.

Gram's own merges onto one base branch of one repository launch one at a time, across threads
and workspaces. Each reads GitHub afresh, compares the base branch's current tip with the one its
check ran on and launches under that branch's lock. GitHub's `baseRefOid` is not used for this: it
stays at the base the pull request last synced with until it is pushed to. After a merge, every
other armed `merge_when_ready` in the repository looks again, and a pass on the old tip runs again
on the new one. The lock fences only Gram: a push or merge by anyone else in between is for GitHub
to refuse, with a branch rule requiring pull requests to be up to date, or a merge queue.

Armed pull requests on one base take turns at the check, oldest first, because each merge voids a
pass on the old tip: N of them cost N checks in a row, not N side by side. A merge, or a failed
check, ends a turn at once; a pass that doesn't merge ends it after two minutes, so one pull
request can't hold up the rest. `local_check` asks for its own check and doesn't queue.

One head runs one check at a time on this machine: a second ask for it joins the running one,
and a check on a base the new ask's base descends from is cancelled for it, since its pass
would count for nothing. A running check is also cancelled once its result can't be used: its
`merge_when_ready` is dropped, its pull request merges or closes, or its head moves past the
checked commit. A cancel stops the check's process group, removes its worktree and records it
failed with why; asked again, it runs again. A worker can cancel its own with
`local_check cancel: true`, unless its armed merge would start it again. A joined machine's
check runs on its host and isn't cancelled from here.

Before invoking `gh pr merge`, Gram records a durable fence for the base, the expected PR head
and the checked tip. Only fence commits reserve the SQLite connection and temporarily use
`synchronous=FULL`; each returns after its WAL sync, then restores `NORMAL` before ordinary
writes continue. A timeout, crash, interruption or ambiguous non-zero exit keeps that fence
across restarts and changes to the intent. Time alone never clears it. A fresh GitHub read must
show the PR merged at the expected head, or still open at that head after an explicit provider
rejection of the merge mutation. A generic process error, an unreadable response, a different
head or a closed PR leaves it fenced. Confirmed moved tips are retained across restarts too.

The owning worker is told immediately when the outcome is uncertain, and its ledger/status
waiting reason names the fenced PR and head. Inspect that PR on GitHub if it stays stuck; Gram
continues observing it but does not retry an ambiguous external write. A manual merge at the
expected head can resolve it. For a PR merged at another head, or closed without merging,
`resolve_merge_fence` is the explicit action named in its ledger waiting reason. The owning
orchestrator may call it for its worker; any other caller requires the user's approval card,
including a worker under full autonomy. Gram pins the approval to the pending attempt, reads
terminal MERGED or CLOSED state and the original base branch directly from GitHub, and rechecks
ownership atomically with the durable resolution. It never lifts a merge hold. It durably retires
older local passes, so later merges read the base fresh and use a check started after resolution.
An OPEN or unreadable PR, an unreadable base or a changed owner leaves the fence in place.
An unapplied timeout without terminal evidence stays fenced for human investigation rather
than guessing from an open read.

An armed merge that can't go yet says why on the pull request's status (`pr_status` under
`bound.mergeWaiting`, the ledger and the PR context): its turn, the pull requests in `after`, a
tip GitHub still reads as one Gram moved on from, a merge whose outcome isn't known, or GitHub out
of reach. The last three are asked again every two minutes, and after three of those Gram logs a
warning and tells the thread once.

A check under way when Gram quits keeps running under a wrapper that leads its process group,
writes the exit status beside the worktree and stops the group 30 s past the timeout. On the next
start a check whose process is verifiably the same is followed to its end, and one that ended
while Gram was closed keeps the status it wrote; both read **kept running while Gram was
closed**. A check whose process is gone with no status runs again once from the start and reads
**restarted after Gram quit**; a second cut-off fails with that reason.

Gram runs one local check at a time on a machine by default, or two with 12 or more cores;
`workspaces.localCheckConcurrency` (Local checks at once) changes it. A worker on a
[joined machine](MACHINES.md#its-local-checks) has its check run there, one at a time on that
machine. Waiting checks read
**queued for local check (n ahead)**, and a check's timeout starts only once it runs. A sweep
five minutes after start and every six hours forgets finished checks (passes after 30 days,
everything else after 7), keeps the logs within 256 MiB and reclaims only work folders with
Gram's own name that no running check uses.

Failures keep missing-command and PATH diagnostics, the timeout, signal, exit or conflict
classification and a redacted output tail. The check runs the PR's own scripts, as CI does, so
a change that weakens a test is the reviewer's to catch. The result is the user's own, not a
GitHub status.

## Workspace memory

Memory is a folder of short notes, one per subject, and the `MEMORY.md` index, one line per
note (`- [[name]]: what it holds`). A note opens with front matter: `name`, a one-line
`description` that decides whether it is worth reading, and a `type` (goal, decision, repo,
project, feedback or reference). An orchestrator's new workspace starts with only `MEMORY.md`, a
seeded index with suggested note names. Notes such as `goals.md`, `decisions.md` and
`standing-decisions.md` are created when there is something to record.
`memory_list` reports actual files; `memory_read` returns a missing-file error for
an unwritten topic. Suggested names do not establish recorded goals or decisions.

An orchestrator and its workers share one memory, while that orchestrator holds the workspace:
every one of them reads it and writes it with `memory_append` (a dated entry, no read needed),
`memory_edit` (one passage, which must appear once), `memory_write` (a whole note) and
`memory_delete`. The orchestrator curates it by convention, folding duplicates together, pruning
what is stale and keeping the index true; nothing locks writing to it.

A worker sees only plain notes: a file named for a credential or with front matter marking it
private reads as missing, as before. Where a note's text holds something shaped like a
credential or token, the worker reads the rest of it with each block that holds one (a
paragraph, a list item with its continuation lines, a heading, a code fence or key block) replaced
by a line naming the lines withheld and why (`[withheld: credential-shaped, line 7]`); `memory_list` lists the note and names it under
`keptFromWorkers` too, as read without those lines, with the kind of problem, never the text. A
block shaped like a credential (a credential word, a pair, a record, a command), whose check
names a value without bounding it, takes its whole section with it: for a heading, everything
under it, subsections included; otherwise everything from the heading above it to the next
heading as high, or the whole note when no heading comes first but one comes later. In a note
with no headings at all (a flat list of dated entries) it takes only what could hold its value
instead: its nested items, the list it introduces with a `:`, and the blocks beside it that are a
few words a line, a code fence or a password-shaped word; the dated entries around it still read.
A bare `key` (an object's key, a key decision) is no credential word unless a value follows it
(`key: x`), or a password- or product-key-shaped word comes after it in its line, the table rows
under it or, when its line ends on it, the next line; an `api key`, `deploy key`, `private_key` or
`key pair` always is. Credential words in Russian, Greek, Chinese, Japanese, Korean, Arabic,
Hebrew, Hindi and Thai count too. A block shaped like a token,
which bounds itself, goes alone, with the next block when it ends leading into a value (`is:`)
and the bare runs of token characters beside it. What a worker is shown always passes the
whole-note checks below. A note is held back whole when nothing plain would be left, when its
front matter or a delimiter isn't plain, or when it holds characters other than plain text or
escape syntax, which no part can be judged apart from. Ordinary typography is plain text:
punctuation, symbols and emoji, numbers, spaces, accented letters and Greek, Cyrillic, CJK,
Arabic, Hebrew, Devanagari and Thai letters, with the checks reading look-alikes, fullwidth forms
and `:`-like signs as the ASCII they pass for. What isn't: control and format characters
(zero-width, bidi overrides, tags), private-use and unassigned code points, invisible letters,
runs of variation selectors or stacked marks, fullwidth and mathematical letters, small capitals
and IPA, other look-alike scripts, a variation selector after anything but an emoji or keycap
base, and a word mixing Latin letters with letters of any other script (unit letters such as `μ`
and `Ω` aside): `memory_list` names it under
`keptFromWorkers` and `memory_read` refuses it (`kept_from_workers`) with the line and the kind
of problem. The memory editor says which, beside the file. ARNs (the colons of
`arn:partition:service:region:account:` are structure, the resource is still checked), account
ids, cited SHAs (after `at`, `head`, `commit`, `merged as` or a PR number), cited UUIDs (after
`thread`, `run`, `request`, `id` and the like, capitalised or not), EC2-style resource ids, plain
paths, `NAME=value` pairs whose value is lowercase words joined by `-`, and long hyphenated
names (`qa-2026-11-19-use-cases`) are not taken for tokens; an uncited UUID or full-length hex
run still is, and so is an AWS key id however it is spelt. A worker whose orchestrator no longer
holds the workspace is told which of that is the case. Source:
[memory filter](../packages/server/src/orchestration/memory-filter.ts).

`search_transcripts` is full-text search over the workspace's own conversations: its
orchestrator's thread and its workers', archived ones included, ranked with what was said above
tool names and inputs. It reads the index behind `search_threads` but answers only from the
caller's workspace, and gives each hit's thread, its `seq` (place in the thread), the message's
role and a snippet; `threadId` narrows it to one thread, `workersOnly` leaves out the
orchestrator's conversation and `withText` adds the message's text, cut at 2,000 characters.
Everything it returns is scrubbed. An orchestrator, its workers and a running memory update have
it; a plain thread does not. Source:
[transcript search tool](../packages/server/src/orchestration/transcript-search-tool.ts).

`memory_read` returns a note's `revision`, the start of the SHA-256 of its text as read.
`memory_write` and `memory_delete` take it: when the note has changed since, nothing is written
and the refusal (`stale_revision`) carries the note's current text and revision, so the caller
merges its change in, keeping what it isn't changing, and writes again. `revision: "new"` only
creates. A worker must pass a revision to replace or delete a note that exists; the orchestrator
may leave it out, as before. Every write is scrubbed, size-capped, kept in the note's history and
shown as a diff in the writer's transcript.

A worker changes only what it can see, into what every worker can still see: a write, append,
edit or delete of a file the read filter below keeps from workers, whole or in part, or a write
whose text the filter would keep from them, is refused (`kept_from_workers`), so a worker's
write never touches or creates orchestrator-only memory. A worker's reads go through the anchored tree, every folder below the data root opened without
following a link, so no symlink anywhere in the path, standing or swapped in mid-read, leads into
another workspace. What a worker reads of memory is an allow-list that fails closed
(`orchestration/memory-filter.ts`). It lists only names of lowercase words joined by `-`, in
folders named the same way, ending `.md`, with no credential word and no token shape in them (a
known token prefix like `xoxb`, long digit runs, letter-and-digit alternation, random letters,
base64 of text), and the `MEMORY.md` index. It reads a file only when the file is plainly safe
prose: printable ASCII, typographic punctuation, Latin-1 letters (folded to ASCII before any
check) and a few symbols that are no letter (arrows, `≥ ≤ ≈ ≠ ± × ÷`, `§ € £`, check marks);
no escape or encoding syntax (`\u`, `\x`, `%XX`, `&#`, `&name;`) or delimiter left open;
no URL or network-path userinfo (`//…@`, `user:pass@`), connection string (`Key=value;` fields),
password-file record (four or more non-empty `:`-separated fields, as in `.pgpass`, not IPv6),
`user:pass` pair ending a short line or as a value (`login=amy:pw`), Redis ACL rule or `AUTH`
command (after a prompt or in a sentence), or client password option (`curl -u user:pass`, a
`-p`/`-w`/`-a` beside a user flag); no strong credential word or stem anywhere (secret, token,
key, password, pwd, cookie, credential, bearer, dsn, `requirepass`, `masterauth`, `client_send`,
a word ending in `pw` like `bindpw`), nor a weak one (auth, session, pass, env, private, acl,
login, bind) with a value right after it or leading a bare directive line (`AUTH amy orchard`,
not a sentence), camelCase and snake_case split first; no base64 or hex that
decodes to text, however it is split (spaces, lines, commas, list markers, quotes); and no
token-like run once cited commit SHAs (a pure hex run after `at`, `head`, `commit`, `sha`,
`merged as` or a PR number, or before `…`, in a clause with no assignment before it and no
credential word) and plain paths are taken out. A
header, if any, is one closed `---` block that is a flat map of plain scalars with no `private` in
it. A worker's reads apply these checks block by block as above, and its writes to the whole
note; the orchestrator sees it all. A worker can still offer a lasting fact with `learned` on
`report` (up to 500 characters)
instead of writing it; the digest shows it to the orchestrator, which records it only when it
holds for later work. Solo
threads have no workspace memory.

### Known limits of worker memory reads

The worker read filter is defense in depth, not a guarantee. It lowers the chance that a
credential copied into memory reaches a worker's provider through `memory_read`; it doesn't make
memory a safe place for credentials.

- **Workers can read the files directly.** A worker is a local agent CLI running as the user on
  the same machine. Memory lives under Gram's data folder
  (`<data>/orchestration/<workspace>/`), and the filter only governs the `memory_list` and
  `memory_read` tools. A worker allowed to read files outside its checkout can open them there.
- **Writes are scrubbed, more narrowly.** What Gram writes to memory (`memory_write`,
  `memory_append`, `memory_edit` and a memory update's adoption) passes through the same scrubber as
  Gram's logs, which redacts the credential shapes it knows. That scrubber is narrower than the
  read filter, and a file edited by hand outside Gram isn't scrubbed at all.
- **What reviewers found, and what's left.** Independent reviews of #198, rounds 8 to 13,
  found the classes below. Each is fixed and has a test in
  `orchestration/memory-headers.test.ts`. Encodings and formats not yet covered may still get
  through.
  - Front matter that hides a private flag: a `...` close, comments, other fence styles, nested
    or tagged YAML.
  - Auth headers and cookies, including credential labels written with `_` as the separator or
    inside camelCase and other compound names.
  - Encoded credentials: escaped, percent-encoded, HTML-encoded and base64 forms, including
    nested and mixed encodings, short or line-wrapped base64, and base64 or hex split up by
    punctuation, list markers or quotes.
  - Look-alike and invisible characters: full-width letters and zero-width separators.
  - Credentials behind a delimiter left open, such as an unclosed key block or code fence.
  - Token-shaped file and folder names.
  - User and password pairs in URLs, including scheme-relative ones.
  - Database connection strings, and password-file records like `.pgpass` lines.
  - Redis, LDAP, SMTP and proxy configuration directives, and Redis `AUTH` in a prompt
    transcript or a sentence.
  - Passwords given as command-line options, as `curl`, `docker login`, database clients and
    `ldapsearch` take them.
  - A labelled credential that the commit-SHA exemption let through.
- **Two accepted limits.** A token typed one character at a time between separators reads,
  because no single piece looks like a token. An unlabelled hex value written as a cited commit
  reads, because it can't be told apart from a commit SHA.

Memory persists in a versioned filesystem tree, with `CURRENT` naming the adopted
version; opening another session preserves existing files. Startup explains the
sparse layout. It carries recorded standing decisions when
present and warns when they cannot be read for reasons other than absence.

## Workspace shared folder

Each workspace has a shared folder: plain files that every thread in the workspace reads and
writes, kept when threads end and machines stop. Workspace memory is short notes the orchestrator
curates and its workers also write, each write checked against the revision it read. The shared
folder has no curator: the last write wins, and the control plane keeps what it replaced. Solo
threads, which have no workspace, and memory updates get no shared folder.

- **Where it lives.** Gram keeps the folder with its own data, at `<data>/shared/<workspace>/`. A
  thread on this machine is given that folder. Each session gets it as an extra directory beside
  the folders you granted, and its instructions name it.
- **Threads on other machines.** A thread on a joined or provisioned machine is given a mirror on
  that machine, under the host's own folder (`shared/<workspace>/`, or `GRAM_HOST_SHARED`). While
  the machine is connected, Gram brings the mirror and its own folder in step every five seconds,
  in both directions. A session's open waits up to 30 seconds for the mirror to be in step. On a
  machine that has never held the folder, the open waits 3 seconds at most and the first copy
  carries on in the background. A round does at most 200 steps, or about 20 seconds of them after it has listed both sides (always at least one), then the next
  starts at once and lists both sides again, so a first copy is many short rounds: in each, deletes
  go first, then every file the machine wrote, then what it is owed, newest first among files up to
  64 KB, then up to 1 MB, then larger. Files over 64 KB go three at a time; deletes and smaller
  files go one at a time, so notes arrive strictly newest first. A file a thread writes during a first copy leaves its
  machine within a round, and notes and recent files arrive before old and large ones. When the
  machine is readied to stop, the round under way ends at its next step and one last round only
  sends the machine's files up, starting none 10 seconds after it was asked and giving up at 13,
  inside the stop's 15; it logs a warning with how many files it couldn't send, or that it can't
  tell. A file changed on one side goes
  to the other, and a file deleted on one side is deleted on the other. When a file changed on both sides, the later write wins, and an
  edit beats a delete. Every write and delete names the version it replaces, so a file that changed
  again since it was listed waits for the next round instead of being overwritten. What the two
  sides last agreed on is kept in `<data>/shared-sync/`, so deletes still carry after a restart.
  A machine removed for good takes its record with it, and at start Gram drops the records of
  machines no longer paired; one that joins again begins with a first copy.
- **What a delete can't do.** Each copy of the folder names itself in a `.gram-mirror` file made
  with it. A copy that comes back with another name, or none (a machine back under its old id on
  a new or wiped disk, a folder made again), is a first copy: files go both ways and nothing is
  deleted. One round deletes at most 20 files on a side, or more only when they are under a tenth
  of the folder and don't empty a top-level folder of more than 20, judged on the round's whole
  plan before its budget cuts it: past that, Gram takes the files as lost there, copies them back
  and tells the workspace's orchestrator and you. Delete a large folder a little at a
  time. A file a sync deletes goes to `.gram-trash/` in that copy, kept 7 days, or until a file
  coming in needs the room.
- **What it carries.** Plain files of up to 64 MB, and up to 5,000 files in a workspace. A larger
  file stays on the machine where it was written, and Gram never deletes it on either side. Each
  machine's copy takes in up to 2 GB from the sync, files on their way in counted whole from their
  first part; a file that would take it past that waits
  there until a delete makes room, so one machine can't fill another's disk. Links,
  and names Gram keeps for itself (`.gram-*`, and a name ending `.gram-remote`, which is a
  stand-in for a file a machine doesn't hold), are never carried or followed. A machine's copy
  lists a stand-in Gram wrote as the file at the version it names, which a sync brings down in its
  place and never sends up; one that was edited or renamed leaves its file alone on both sides,
  never read as a delete. A name that may hold
  a secret (`.env*`, keys, `credentials.json`, anything under a credential folder, as a mock brought
  from another machine is checked) or that has a part starting with a dot stays where it was written: never
  carried, and never deleted on either side. Writes arrive under
  `.gram-incoming` and are moved into place whole, so an agent never reads half a file. Each copy
  keeps the hashes it has read in `.gram-hashes`, so after a restart only a file whose size or
  time changed is read again.
- **Earlier versions.** Beside the folder, which stays a plain folder and stays the copy that
  counts, the control plane keeps a store: each version's body by its SHA-256 under
  `<data>/shared-store/<workspace>/objects/`, and a numbered log of changes in Gram's database
  (path, hash or none for a delete, size, time, the machine it came from, the thread when exactly
  one of the workspace's unfinished threads is on that machine, whether it was part of a conflict,
  whether it is a refused delete's copy back, and whether its body is kept).
  - **What a round replaces is never lost to a slow store.** When a round overwrites a file in the
    control plane's folder, the old file is first moved out of its path into the folder's trash
    and hashed there, and only the version the round had seen is replaced (any other is put
    back). Once the new file is in place the old one moves on to the store's `staged/` folder,
    or stays in the trash when staging has no room, and the store copies it from there. A stop
    while the old file is out of its path puts it back when the folder is next opened. A writer
    that still has the old file open can change it after that, so the store keeps a private copy
    of it, hashed before it is named by its hash, never the staged file itself. A file a round
    deletes goes to the folder's trash, checked the same way, and the store copies it from there.
    The round never waits for the store: one worker per workspace hashes, deduplicates and logs
    what rounds hand it, in order, from a queue of at most 1,000 changes and 512 MB staged. Past
    the queue, a change is logged without its body, or not at all, with a warning and a notice.
    Staging is counted at its size on disk each time, so a file an open writer keeps growing still
    counts. A hash a machine sends is used only if it is a SHA-256 in hex.
  - **Conflicts.** When both sides changed a file, the loser and then the winner are logged, both
    marked, so the latest entry for a path is always what the folder holds. When the control
    plane's write wins, the round reads the machine's version into the store before it overwrites
    it there, each part checked against its hash and size. If it can't, the version is logged
    without its body, with a notice. A delete that lost to an edit has no body to keep.
  - **Also logged:** what a round sends a machine, before the next listing would find it, and what
    a thread on this machine writes or deletes, from the folder's listing every five seconds. A
    version that lived less than one listing is missed. The store copies a current version, to
    keep it from a later local overwrite, with a copy-on-write clone where the file system has one
    (APFS, Btrfs, reflink XFS) and otherwise a copy of no more than the size it admitted, through
    the file it opened: never a hard link, since agents rewrite files in place, and never through
    a linked folder or file. Without copy-on-write the control plane writes each kept version
    twice.
  - **Room.** The store isn't counted in the 2 GB a copy takes in, so it never makes a copy refuse
    a file. It keeps up to 4 GB of bodies per workspace, a body admitted only once its size fits
    (room it can't count is no room). It looks after itself: an earlier version is dropped 14
    days after it was replaced or deleted, and when a body doesn't fit, the earlier versions
    replaced longest ago are dropped until the store is under 3 GB. A file's current version is
    never dropped, and the log marks a dropped version as not kept. At each start and hourly the
    store removes copies a crash cut off before they were kept (they never count as held),
    finishes a removal a crash cut short and marks not kept any body the log claims but it
    lacks. It drops nothing before it has listed the folder since it started, and never a body
    that listing found on disk. Each listing keeps again the body of a current version the store
    has lost. Only when the current
    versions alone fill it does it log changes without their bodies, which can't be restored,
    and tell the orchestrator and you once.
  - **Lifetime.** A workspace's worker stops when the workspace is removed, and nothing is logged
    for a removed workspace; it stops with the server too, a copy under way finishing first, and
    what was set aside but not yet logged is cleared at the next start.
  - **Position.** Each machine has a position in the log: the latest version the last round that
    left both copies fully in step knew it held every path's latest of. It may hold newer changes
    still, and it is kept in memory, so after a restart it waits for the next round.
- **When it hits a limit.** The workspace's orchestrator is told in its digest, and you by a
  notification on the orchestrator's thread, when a copy passes 80% of the file or byte limit,
  reaches it, holds a file back (too large, or a name kept back above, with its path) or refuses
  a round's deletes. Each is said once when it starts, not every round, and a limit again only
  after that copy has fallen back under 75% of it.
- **Seeing the whole folder from its log.** The orchestrator and workers have two tools that
  only read: they answer from the log as it is and change nothing. They make or open no folder,
  on the control plane or the caller's machine, start nothing, and read no file's bytes; before a
  session has started the workspace's log they say it isn't running yet. A path is named as
  `<shared>/…`, relative to the folder, or under the control plane's own copy. The store's own
  listing, every few seconds, logs what the control plane's folder holds that the log doesn't (a
  file changed outside the sync), and each answer says when that listing began (`listedAt`) and,
  when it was cut off, failed, or left out a file it couldn't read or log, that the log may be
  behind (`incomplete`). The listing notices a change by size and modification time, and each
  answer says so (`seen`): an edit that keeps both shows only once the file changes again. A
  name that a case-insensitive file system matches only by another spelling counts as gone.
  - `shared_ls {prefix, sort, writer, limit, offset}` lists every file whether or not it is on
    the caller's machine: size, writer (the thread the round put the change down to, a
    description, not a right), when written, when a tool last read it (`shared_get` counts as a
    read), whether the caller's copy holds it, and how many
    versions it has. `sort` is `size` (largest first), `age` (oldest first) or `read` (never read
    first).
  - `shared_history {path, limit, offset}` lists a path's versions, newest first, and whether the
    store still keeps each earlier one's body.
  - `shared_ls {archived: true}` lists what `shared_archive` took out, while the store still
    holds its body.
  - An answer holds at most 500 rows and 48,000 bytes as UTF-8 JSON, envelope included; `next`
    is the `offset` of the rest. Unknown fields, a `..` in any spelling and over-long paths are refused, and a refusal
    never repeats an absolute path.
  - `shared_restore {path, version}` (the orchestrator and workers) puts a version back, by
    default the last before a delete, and `shared_restore {prefix}` what is archived under a
    folder. `shared_rm {paths | prefix}` and `shared_archive {prefix}` (the orchestrator alone:
    who wrote a file is inferred, never recorded, so it grants no right to take it out of every
    copy) take files out of every copy. A call tries at most 500 files and names where to go on
    (`after`). An answer takes at most 48,000 bytes as UTF-8 JSON.
  - A deleted version is kept at most 14 days and an archived one at most 30. The store drops
    earlier versions sooner when it needs room, those replaced longest ago first. A file is
    deleted only once the store holds its body, flushed to disk.
  - Every write and delete in a copy of the folder, a sync's too, moves the file out of its path
    into the trash and hashes it there before it goes on, and puts any other file back. A file is
    given its place by a hard link, which never replaces one, and the name it came in under is
    removed at once. So a restore that races a writer is
    refused and the writer's file stays. The path is absent while the old file is hashed. What
    always holds, each step's order and what a stop at each leaves are in
    the shared folder's tools that write.
  - A round deletes from a machine the version a tool removed, however many there are, and an
    old copy a machine that was away still holds as the two last agreed it, when the store holds
    that version. Anything else a machine holds for that path is an edit and goes up. If the round can't read
    what the tools deleted, it leaves every file the control plane lacks and counts it as owed.
  - Once a week while the folder is past half of what a copy takes in (1 GB or 2,500 files), the
    orchestrator's digest gets a tidy line: the five largest top-level folders, when each was last
    written and read, and the largest that has gone a week unwritten and unread as the one to take
    out first. You aren't notified of it.
- **What a session knows of its copy.** A session's instructions say where the folder is and how
  it works, and nothing that changes: they are passed again whenever the session opens, and a
  changed system prompt loses the model provider's cache of the whole conversation.
  `shared_status` says how many files the folder holds and how large it is, how its copy stands
  (when it was last complete, or how many of the files have arrived), which version of the folder its copy is in step with
  (`version: "812 of 814"`; a copy on the control plane's machine is always at the latest), how many of the machine's own files haven't left it and
  the first of their names, and whether a limit is hit or a round's deletes were refused.
  `shared_get {paths | prefix, waitSeconds}` brings files, named as `<shared>/…` or by their path on
  the thread's machine (or every file under `prefix`, up to 100 a call), into the thread's copy and
  answers once each is there at the control plane's hash: for a thread on another machine it runs
  that machine's round, for up to 30 seconds a file. `waitSeconds` (at most 300) first waits for a
  path nobody has written yet; without it such a path is answered as not there at once. It answers
  for each file whether it is here, or on the control plane but not yet here, or why a held file
  never will be. It took the place of `shared_wait`. The numbers are what the last round with that machine found, kept in
  memory, so after Gram restarts they wait for the next round.
- **A report waits for its files.** When a worker on another machine reports, Gram first brings
  that machine's copy in step (for up to 30 seconds). If files written there still haven't reached
  the control plane, the report carries one line from Gram, not the worker, naming them, and the
  worker is told the same.
- **Limits.** A host older than this release (one that doesn't name `shared-folders`) runs its
  threads without a shared folder. Claude Code, Codex and Antigravity are given the folder as a
  directory they may write. OpenCode is told where it is but not given it, so it asks as it would for any folder
  outside its checkout. The folder isn't a place for credentials: whatever an agent writes there
  reaches every thread in the workspace.

Source: [shared folders](../packages/server/src/shared/shared-folders.ts),
[sync](../packages/server/src/shared/sync.ts), [one copy on a machine](../packages/server/src/shared/tree.ts).
[The store and its log](../packages/server/src/shared/shared-store.ts).
What is weak in it and what is being built instead:
the shared folder rethink.

## Pausing a workspace

Only the user pauses or resumes a workspace (title bar, sidebar, palette); no
agent tool can. The user's pause stops the orchestrator and every live worker without
interrupting anything: Claude Code refuses every further tool call, Codex is asked to
end its turn, and each agent ends its turn itself once the step it is on finishes. So
a pause takes effect at the end of the current tool call or turn, and the UI says
"Pausing… finishing the current step" meanwhile. A card waiting on the user stays
theirs, and sessions keep their conversation. Workers the user is talking to keep their turn. While paused, queued messages, wakes, PR and run monitor notices and
digests are held; a held notice is replaced by its newer one. `merge_when_ready`
intents stay armed and merge nothing; a merge already launching finishes first. No
worker is spawned. Resume sends the
orchestrator one digest covering the pause, then lets workers go in batches of three,
45 seconds apart, those it stopped told to continue where they left off. Pauses the
server makes (delivery failure, parking, re-enabling) stop only the orchestrator.

## A fresh orchestrator session

Fresh session (the refresh icon in the orchestrator's header, its `/` menu, the palette and the
thread menu) replaces the orchestrator's agent session with a new one under the same thread. The new session
boots from its role, `MEMORY.md`, the standing decisions, the charter and the ledger, so workers,
features, pull requests, held briefs, questions, what waits on the user and queued messages all
carry over; the conversation, tool output and prompt cache don't, compacted or not, except the
last few exchanges with the user, which the boot digest carries fenced as material so the new
session knows what it already told them. Workers keep
their own sessions. It is offered whatever the context fill: compaction handles a full context, and
this is for dropping what the conversation holds.

**Save to memory first** is on by default: the old session gets one checkpoint turn to write down
what isn't in memory yet, and the cut follows when that turn ends. Turned off, it is a hard cut
(`orchestrator.handoff` with `checkpoint: false`): the running turn stops as Stop does, which
declines any card it has open, and the fresh session starts at once. Use it for an orchestrator
that is stuck, looping or confused. The transcript's divider reads "New session · you asked for
one, without saving first", the boot digest tells the new session that memory may be missing what
the last one was doing, and the next memory update's `input/INDEX.md` marks the orchestrator
thread to be read early, so what wasn't saved can still be recovered from the transcript. A
session in error skips the checkpoint the same way.

Source: [handoff](../packages/server/src/orchestration/service/handoff.ts).

## Idle compaction

A large Claude thread left idle is compacted with its own `/compact` just before its one-hour
prompt cache expires, so the next wake starts from a summary instead of writing the whole
conversation into the cache again. It is on by default for each workspace's orchestrator and
for its workers while they wait on something armed; Settings → Workspaces (`idleAutoCompact`,
`idleAutoCompactKinds`) turns it off or leaves workers out (`["orchestrator"]`), and settings by
chat can change both with the usual approval card.

- **Which threads.** Claude only, with at least 150K tokens of context, when the last turn's
  cache writes were all one-hour writes. Codex reports no cache lifetime, so it never qualifies.
- **Which workers.** Only one waiting on armed automation, as the ledger says it: a pending
  `schedule_wake`, a run or PR monitor, or an auto-merge. One that finished, or waits on a person,
  isn't compacted: no next turn is expected to use the summary. Nor is one whose soonest wake is
  due before the compaction's deadline, since that wake's turn reads the warm cache itself. Both
  are looked at again when it falls due. The wake or monitor itself holds nothing: it is Gram's,
  not the agent's work, and what it delivers waits behind the compaction's turn.
- **When.** 55 minutes after the start of the thread's last request, and at least 10 minutes
  after its turn ended. It must start within 59 minutes of that request; past that it is
  skipped.
- **What holds it.** Typing in any composer in the last two minutes, a draft for the thread, a
  window whose draft reports are 75 seconds stale, a thread that isn't wholly at rest
  (background tasks, subagents, waits), a paused workspace or feature, a worker the user is talking to,
  or an open worker question. A held compaction looks again every 30 seconds until its deadline.
- **Before a stop.** A deployment that stops the server when it is idle asks it first
  ([before an idle stop](EMBEDDING.md#before-an-idle-stop)), and what waits for its time goes then.
- **A stopped server.** With an [outside scheduler](EMBEDDING.md#an-outside-scheduler), a waiting
  compaction is registered with it, so a server stopped without asking (a new version, a lost
  machine) is started for it; one held when the server was asked to stop isn't, since what clears
  the hold starts the server anyway. A server that starts plans again what its threads' last
  turns left owed: what fell due while it was stopped goes at once, and a last turn that was the
  compaction plans none. Design note.
- **Afterwards.** The transcript shows Gram's request and a marker with the outcome and a link
  to the setting. A compaction that didn't complete is retried only after the context has grown
  by a tenth. After an orchestrator's compaction, its next digest carries its boot context again.

Source: [idle compaction](../packages/server/src/orchestration/idle-compact.ts),
[composer presence](../packages/server/src/runtime/composer-presence.ts).

## AI helpers and context consent

Helpers generate titles, recaps and suggested replies independently of coding
threads. New settings choose local Automatic. Opening-message and
conversation consent are separate for Claude/Anthropic and Codex/OpenAI and start
off. Existing gateway consent grants no local permission. Automatic prefers
**discovered** Haiku 5.5, then discovered GPT-6 Luna; explicit saved choices win,
and an unlisted model stops. High effort is used only when listed. Authentication,
restriction or consent failures stop; no local policy implicitly routes to a gateway.

The coding agent can write its own end-of-turn recap with the `wrap_up` app tool
(plain threads and workers). It is a data part on the turn's reply, so it needs no
helper, model call or helper consent. The card under the transcript shows it when
the turn ends: a recap, plus one question and up to two buttons only when the next
move is the user's. A button is a reply sent as the user's message, or Push, Create
PR or merge. These open the thread's own controls, and Gram checks they have work
to do. For that turn `thread.recap` serves the agent's recap and skips the helper.
Turns without one keep the helper recap when the helper is on. The helper's recap
setting governs only helper recaps; the agent's box is part of its transcript.
Only the main agent calls it: Claude's session denies a subagent's call. Plain Codex
threads and Codex workers are told its name, since Codex hides MCP tools behind its
tool search.

Claude helpers use an isolated one-shot SDK query: no tools, strict empty MCP,
empty setting sources, disabled hooks/plugins, no persisted history, Standard
speed and a deny permission callback. Context waits for restriction verification.

Codex helpers use the guided adapter built for **CLI 0.166.0**. Newer CLI versions
are accepted with a compatibility warning. It uses
separate ephemeral threads with no environment, requests read-only/no-network
permissions and forbids escalation. Some models can still be offered `apply_patch`, which
has no environment to run in. The child pins and verifies the built-in
ChatGPT inference route before delivering context, overriding inherited custom
endpoints only for that helper child. Older or unknown versions refuse with setup
advice. Residual native tools and ambient CLI host instructions/skills remain
possible: guided is not a complete tool-free or snapshot-only guarantee.

Gateway helpers require explicit helper-source selection and consent bound to the
exact endpoint; editing the endpoint invalidates consent. Subscription access
never pays for gateway requests. Token-dollar estimates are historical, not the
provider's bill or a reliable billing cap. A region-like model suffix provides no
data classification guarantee. Set spending limits at the provider.

Source: [helper settings/model policy](../packages/contracts/src/helper.ts),
[local scheduler transport](../packages/server/src/helper/local.ts),
[Claude helper](../packages/agents/src/claude/helper.ts),
[Codex helper policy](../packages/agents/src/codex/helper-policy.ts).

## Memory updates and selected-harness support

A memory update prepares a candidate. Each workspace chooses how it lands (Memory → Memory
updates, `memoryUpdateMode` in the charter): **Auto**, where a new workspace starts, applies each
valid run at once as a new memory version, which Revert undoes; **Review** drafts it for the user
to adopt or discard. A workspace made before Auto was the start, and that never saved a mode, stays
in Review until someone picks Auto. It reads what its own workspace did, never another workspace's
threads over the same project. A finished conversation in no workspace is read only where the
project is in this workspace alone and the workspace has no owner. Auto keeps
native permissions and adopts only validated, bounded output. It is a separate
transport and permission decision from helper generation and ordinary coding.
Claude Code supports bounded file-tool memory updates on macOS/Linux with
`/usr/bin/python3`: snapshot inputs read-only, candidate/notes writable, native
tools disabled. On a headless server the session runs on the workspace's orchestrator's machine
while the files stay on the server
([Embedding](EMBEDDING.md#memory-updates-on-a-headless-server)).

Codex memory updates are guided at CLI 0.166.0: workspace-write sandbox and on-request
approvals, with instructions guiding snapshot reads and candidate writes. Native
tools can access other permitted files. Gram validates candidates before Review/Adopt or per-run Auto applies them. Complete file-only native-tool confinement is unavailable;
strict file-only policy refuses this route. Newer installed Codex versions are accepted
for memory updates with a compatibility warning. Older or unknown versions remain unavailable
for memory updates while ordinary sessions stay available.

### What a memory update reads

A memory update reads what happened since the last adopted one, never a whole transcript. Gram
writes one file, `input/sessions/001-since-the-last-memory-update.md`, oldest first, each entry
dated and naming its source: workers' reports (summary, what each says it `learned`, its PR),
merges Gram recorded, worker questions the user or the orchestrator answered with their answers,
each thread that finished (a merged pull request included) with its last `wrap_up` recap, open or
closed (no model call is made for it), and the memory notes written since. What others wrote is
quoted line by line, so a report can't pass for an entry of its own. Memory itself, `standing-decisions.md` and `questions.md` included, is in `input/memory/`.
`search_transcripts` and `read_transcript` are refused to such a run. What it costs follows what
happened since the last update, not how long the conversations were: one run reads at most
160,000 characters (about 40k tokens), and the next reads on from where it stopped. An update with
nothing new to read doesn't start.

Each workspace keeps a cursor (`dream_cursors`): the last worker report and orchestration event
read, and a time. Adoption moves it on; a discarded draft leaves it, so the next update reads the
same again. Upgrading to this release starts every workspace's cursor at the upgrade: the
transcript backlog earlier updates kept is dropped, not caught up. Existing memory and its
versions are untouched. A run given threads or agent sessions to read (`threadIds`,
`agentSessions`) and an import still read transcripts, as described below.

Unless a model is picked, a memory update runs on the recommendation's Scoped tier on the
harness of the saved default (Claude Sonnet 5.6 on Claude Code, the Sol models on Codex): the work
is filing short records, not reading long conversations. A default on a gateway profile is kept as
it is.

### Auto

In Auto a run that passes validation is adopted without review, as a new version whose
`.adopted` note names the run, its mode and its one-line summary (History shows them). Its
guard rails:

- `standing-decisions.md` (whatever its case) is never the run's: memory's text is carried as it
  is, so the user's rulings change only by their word.
- Its output is held to memory's path rules and caps; anything past them fails the run and
  nothing is applied.
- Every file is scrubbed on the way in, as any memory write is.
- A note the orchestrator or a worker wrote while the run went keeps that write; the run's other
  changes land. Memory adopted or restored to another version meanwhile stops the run, which stays
  on the Memory page to look at.
- A run that changes nothing makes no version, and what it read is spent. The last three such
  runs and the last ten applied ones are kept to look at.

The user is told in one line (`Memory updated (0008): …`), never with a review card, and the run's
thread is closed. **Revert** on the Memory page (`dream.revert`), while memory is still at the
version the run made, adopts a new version that puts back each note the run changed as it was
before the run, and keeps every note written since: a note the run changed and someone wrote again
keeps that write, and `standing-decisions.md` is never touched. All three versions stay in
History, which keeps twenty. What the reverted run read stays read, so the next update doesn't
apply it again. Switching a workspace to Auto discards the drafts of earlier updates of this kind
waiting for review, after asking; what they read is read by the next update. Drafts of picked
threads and imports stay.

### When it runs

**Update now** on the Memory page runs one at once. An automatic update starts only when both
conditions hold: at least `memoryUpdateEveryHours` (1 to 168, default 24) since the last update
began, and at least `automaticDreamThreshold` (1 to 1000, default 50) new items since the last
update's cursor. New items are what the update would read that is worth remembering: worker reports
that say what they `learned`, merges, answered questions and finished threads. Progress reports
without a lesson are left out: they are status, many to a thread, and the thread's finish and recap
stand for them. Gram counts them from its own store, checking the time first, and calls no model to
decide, so a workspace where little happens spends nothing on memory updates. Either field turns
automatic updates on and the other takes its default (`memoryUpdateRuleOf`), so a charter saved
with only the old schedule or only the old completed-thread threshold keeps running, now behind
both; with neither, updates run when asked. A new workspace starts with neither; one that has them
saved keeps them.
Settings → Workspaces → Advanced edits both, the
Memory page's Run picks the hours, and both show where each condition stands ("Next update after
24 h and 50 new items: 7 h left, 38 of 50 so far"). A pause, a parked orchestrator, a worker the
user is talking to, a run under way or an unavailable model holds it; in Review a draft waiting
for review holds it too, so drafts don't pile up. The schedule is checked every 10 minutes.

An update that failed counts for the time, and the Memory page says so, with what to do about it
(sign the agent in, have a spending limit raised, let Update now pick a model again).
Source: [what it reads](../packages/server/src/orchestration/dream-recent.ts),
[memory update service](../packages/server/src/orchestration/dreams.ts).

### Reading transcripts

A memory update is given a goal and tools rather than a procedure. Gram lays out what is new
since the last update, with `input/INDEX.md` listing each session newest first (what it is, when it
was last active, how much is new, the digest of what came before). The memory update decides what
to read and how deeply, favouring recent sessions and the orchestrator's own thread, and skips what
holds nothing durable. `dream_search` finds text in one file or across a whole folder;
`search_transcripts` and `read_transcript` follow a lead into the workspace's older conversations,
open or archived, which only a running memory update can read this way. It writes the candidate as
it learns, keeping it a whole memory at every point, never asks or waits for the user (questions go
to `questions.md`), and stops when it judges it has covered what is relevant rather than reading
everything. Source: [memory update prompt](../packages/server/src/orchestration/dream-prompt.ts),
[transcript reader](../packages/server/src/orchestration/transcript-read-tool.ts).

A memory update writes memory as notes with front matter and `[[links]]`, and checks it before it
finishes: `dream_check` lints the candidate as a whole (links that name no note, two notes on one
subject, notes the index doesn't name, an index over its 4 KB target, long index lines, notes with
no description), and the prompt asks it to say on each new or changed entry a later session will
act on how it was verified. When it says it is done, Gram runs
the same check; a broken link, a split subject or an oversized index sends it back once with the
list, and whatever is left after that is appended to the report under "Checks by Gram" for the
reviewer. The check never refuses output; the caps and path rules do that. Source:
[memory checks](../packages/server/src/orchestration/memory-lint.ts).

Selected-harness preflight reads discovery, model/profile and support before
startup. It does not run a provider turn, open a page or grant permissions.
Admission revalidates startup inputs; stale roster/membership changes require retry.
Source: [memory update support](../packages/agents/src/dream-support.ts),
[support service](../packages/server/src/agent-support/service.ts),
[memory update service](../packages/server/src/orchestration/dreams.ts).

Automatic memory updates start off; turning them on in a workspace's settings starts
with 24 hours and 50 new items. Source: [schedule](../packages/server/src/orchestration/dream-schedule.ts),
[what it counts](../packages/server/src/orchestration/dream-recent-items.ts).

## Codex ownership and reopening

Every thread and side chat runs on an app-server of its own, which stops when its session closes
or fails to open, so a rested thread takes its next message whatever the other threads are doing. It
costs about 25 MB of private memory for each open thread, measured at 0.180.0 on Linux before any
tools run. Sign-in checks, model lists and history run on other app-servers, which hold no thread.
Signing in to a connector inside one thread reloads the connectors of every open Codex thread on
that machine that uses the same Codex home, without ending their turns.

The provider-thread fence outlives Gram listeners and discovery-server retirement.
As measured at 0.162.1 and assumed since, `thread/closed` or unsubscribe acknowledgement cannot establish
recorder/writer release. Only observed **owning-child exit** clears the fence.
Where sessions do share an app-server, after closing the final Gram scope both replacement-child
resume and same cached child reopen refuse while that owner lives, including normal closed-thread
reopen.
Held sibling sessions are preserved; Gram does not kill them to clear the fence.
Multiple scopes on the same exact child/auth identity are counted. An unsettled
open conservatively requires owner exit too. This is not an OS-wide ownership lock
across independent server layers or Gram processes.

Source: [thread ownership](../packages/agents/src/codex/thread-ownership.ts).
See [verification](VERIFICATION.md#protocol-native-and-live-checks) for synthetic and live lifecycle checks.

## A broken configuration file

Two files are made to be edited by hand, by you or by an agent you ask:
`keybindings.json` in Gram's data folder (Settings → Keyboard writes it too) and a project's
`.gram/scripts.json`. A broken edit never breaks what they configure. Whenever a version reads
cleanly, Gram keeps a copy of it as the last good one. When a later edit doesn't read cleanly,
whether it is invalid JSON, the wrong shape or one bad key chord, that edit is ignored as a whole,
the last good version stays in use (across restarts too), and Gram writes why:

| File                 | Last good copy                                                      | Why it isn't used                                          |
| -------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------- |
| `keybindings.json`   | `keybindings.last-good.json` beside it                              | `keybindings.json.error` beside it                         |
| `.gram/scripts.json` | `project-scripts/<project id>.last-good.json` in Gram's data folder | `project-scripts/<project id>.error` in Gram's data folder |

The error file names the broken file, lists each problem and says which version is in use. It is
deleted once the file reads cleanly again. Settings → Keyboard and the scripts editor show the
same problems. Nothing is written into the project's own folder. Deleting a file isn't a broken
edit: no overrides, or no scripts, then apply. Without a last good version, Gram applies what it
could read, as before.

## The agent guide

Each time it starts, Gram writes `AGENTS.md` into its data folder: a guide for agents to read on
demand, generated from the release that runs. It explains the roles and approval classes, lists
the files above that an agent may read or edit (and the error files), every setting
`settings_read` shows (and the user-only ones, with why), and every tool, with its class, its
roles and its input fields. `settings_read` names the file's path in its result.

The guide costs nothing until an agent reads it, unlike a tool's description, which every session
pays for at its start. A test (`packages/server/src/guide/agent-guide.test.ts`) builds the whole
server and fails when the guide misses a tool any role is bound with, or a setting. Edits to the
file are replaced at the next start.

## Worktree setup and resume hooks

Commit an executable script with a shebang at `.gram/setup` to prepare a worktree that Gram
creates for a thread. Install locked project dependencies, generate code or copy an example
configuration there. Setup runs once per new checkout and has a 20-minute limit. A restored
worktree gets a new setup attempt. A worker runs `.gram/resume` before its first turn, after a
wake and on a session restart. Keep resume short and safe to repeat. It has a 10-second limit.
In a thread with more than one worktree, each repository supplies its own hooks. If a Gram
path is absent, Gram looks for the corresponding `.agents/setup` or `.agents/resume` file.

On a hosted machine whose provider allows hooks, a repository with no setup hook still gets its
locked dependencies. Gram reads the lockfiles at the root of the commit and runs the matching
install: Bun, pnpm, Yarn or npm, then uv, Cargo and Go. Two JavaScript lockfiles say nothing about
which is current, so neither runs. This install has a 10-minute limit. Commit `.gram/setup` to
replace it, or a script that only exits to turn it off. A personal machine runs no install that
the repository didn't commit. Install scripts of the packages themselves run where the package
manager allows them (npm does by default), before any agent has chosen to install anything. They
have the machine's network rules and no agent or clone credentials.

A hosted machine's provider can keep a setup script for a repository outside it
([Embedding](EMBEDDING.md#worktree-hooks-in-an-environment)). That one runs instead of
`.gram/setup` and the automatic install. The thread shows it as "saved setup script".

Hooks run from the checkout root using the machine's login-shell PATH, with stdin closed.
`GRAM_WORKTREE` names that directory and `GRAM_SETUP=1` or `GRAM_RESUME=1` names the phase.
Use foreground processes. Gram stops the process group after the hook. A script that detaches
or starts a daemon can leave that group, so put ongoing services in a managed service or Preview.
The hook inherits the account's file permissions. Gram supplies no agent or clone credentials
in its environment.
On a hosted machine the hook also gets the machine's proxy, certificate and Rust folder settings,
so an install reaches the registries the machine may reach. A proxy address with a sign-in in it
is left out.

On a personal machine, the project folder must be trusted. Gram asks to run a new or changed
committed hook and remembers the decision for that repository, hook and machine. Answer in
the local Gram app. Paired browsers can view the request. On a hosted machine, the host
provider's environment policy decides. The thread shows the latest result and its log.
An unsuccessful hook leaves the worktree available so the worker can diagnose it.
The agent's first message says what setup made ready, so it doesn't install it again, and which
file to change so the next worktree starts with more. It includes a setup failure and identifies
missing prerequisites when Gram can distinguish them. Worktree hook design

## Project scripts

A project's common commands (build, test, lint, dev) can be saved as project scripts and run
with one click or key instead of retyped or asked of an agent. They live in
`.gram/scripts.json` in the project's own folder, beside `.gram/launch.json`, as plain JSON a
person can edit:

```json
{
  "scripts": [
    { "name": "test", "command": "bun run test", "shortcut": "mod+alt+t" },
    { "name": "web dev", "command": "bun run dev", "cwd": "apps/web" }
  ]
}
```

`name` (up to 64 letters, digits, spaces and `. : / _ -`) and `command` (one line) are required.
`cwd` is a folder relative to the checkout, which must stay inside it. `shortcut` is keys in the
keyboard settings' form and needs ⌘/Ctrl or ⌥ with a letter or digit, or a function key.

Add and edit them from the **Run script** menu, a thread's **Project scripts…** (its More… or the
palette), or under
Settings → Workspaces → a workspace → Project scripts. On first use the editor offers
`package.json`'s scripts, run through the package manager its `packageManager` field or
lockfile names, and a Makefile's targets, each with an Add button. Nothing is added or run on its
own.

A script runs when the user picks it from **Run script** (the Terminal tab's ▷, and the header's
▷ once the project has scripts, which a narrow title bar folds into its …),
from the palette's **Run script…**, or presses its key. It runs in the active thread's checkout
(its worktree), in a Terminal tab named after it that shows the command first and keeps its
output; running it again replaces that tab. The tab shows the run as running, finished (green)
or failed (red). The menu shows each script's exact command, with its folder in the tooltip.

Definitions are read from the project's own folder each time, not from the thread's worktree, so
an agent editing its worktree's copy changes nothing. No agent tool runs a script: only the
user's click or key does.

## Goals with a number

A thread outside a project can work towards a number: test time, a bundle's size, the count of
lint errors. The user says what to reach, and the agent sets it with `set_number_goal`: a name, a
shell command, a target (at most or at least) and how many tries it may take, 5 unless the user
says otherwise and 20 at most. `reads` says what the number is: `seconds` is how long the command
takes, `output` the last number on the last line it prints. The command must exit 0.

Gram runs the command itself, in the thread's checkout on the thread's machine, so the number is
never the agent's word for it. The first run gives the number it began at, and without one there
is no goal. After each change the agent calls `measure_goal` with a few words on what it changed.
Each call uses one try, also when the command fails. A run that a restart or a lost machine cut
off uses none, and one that takes over an hour counts as failed. A command that takes longer than
40 seconds keeps running after the call returns, and Gram brings the agent its number.

The goal is reached when the last number meets the target, and spent when the tries are used.
Until it is reached, the agent can set another only after a new message from the user, so it can't
loosen the target on its own. The command and the files it reads are the repository's, which the
agent can edit: read the diff as well as the number.

Setting a goal asks the user first, naming the command, unless the thread bypasses permissions.
That approval covers the later runs of the same command. If the agent's call ends before the user
answers, its card goes, the command doesn't run, and `measure_goal` says the goal still needs the
user's yes. A thread in plan mode runs none. Each
measurement stands in the transcript as a line with the number, the target and the try.

## Verify recipes

A repository can name the commands an agent runs to check its work, its verify drivers, in
`.gram/verify.json`. The file is optional: without it nothing changes, and Gram adds none of its
own.

```json
{
  "drivers": [
    { "name": "unit", "run": "bun install --frozen-lockfile && bun run test", "kind": "unit" },
    {
      "name": "shots",
      "run": "bun install --frozen-lockfile && bun run --filter @gram/web pr:shots --set tour",
      "covers": ["apps/web/**"],
      "kind": "shots",
      "required": true,
      "timeoutMinutes": 20
    }
  ]
}
```

`name` (lowercase letters, digits and `. _ -`) and `run` (one line) are required. `covers` lists
path patterns (`*` within a folder name, `**` across folders, a trailing `/` for everything under a
folder) of the changes a driver checks; without it a driver covers every change. `kind` is one of
`unit`, `types`, `lint`, `e2e`, `shots`, `flow` and `other`, for reading the recipe at a glance.
`required` says the repository asks that a worker pass it before it reports done; Gram tells the
worker so and refuses nothing. `timeoutMinutes` is 1 to 120, 30 when absent.

Agents run drivers with the `verify` tool. Without `driver` it lists them, which cover what the
branch changed since its base, which are required and how each last ran on the current commit.
With `driver` it runs that one on the thread's latest commit through
[Gram's own local checks](#project-local-merge-checks): in a clean worktree outside the agent's
checkout, on the machine the thread is on, with the record keyed by that commit and the command.
Uncommitted changes aren't in the run. The thread is told how it ended, with the end of its
output fenced as data. A pass is reused for that commit only. A driver's records key apart from
the project's merge check, so no driver's pass counts for `merge_when_ready`.

The recipe is read from the repository's own clone, not the thread's worktree, so an agent editing
its worktree's copy changes nothing until it is merged and pulled. Only a thread in a project the
user added runs drivers, and a folder the user hasn't trusted runs none. Adding the repository is
the trust: a driver whose name and command are as the recipe committed on the project's default
branch has them runs without a card, on this machine or one the user joined or provisioned. Gram
reads that copy from the clone the user added, on this machine, at `origin/HEAD` (else
`origin/main` or `origin/master`), as last fetched. A driver an agent adds or changes on its own
branch, or in the clone's working tree, isn't there until it is merged and fetched, so its first
run asks the user, naming the command, and a changed command asks again; that approval lasts until
Gram restarts. That guards against an agent's ordinary work on its branch; an agent that rewrites
the clone's remote-tracking refs on purpose could still change what runs without a card.

Each run's record keeps its command and the SHA-256 of the recipe file it came from, with the
default-branch ref for a run that needed no card, and Gram's log names each run it was asked for.

A worker whose repository has a recipe is told about it in its role prompt; one without a recipe
hears nothing of drivers. When such a worker reports `done`, Gram looks up the required drivers
that cover its change. The report counts Gram's local passes and matching passing PR jobs on that
head. It also accepts a matching Actions job skipped in a clean run. It names any required drivers
for which Gram found no pass when the worker reported. Workers can't set this record, and a missing
pass doesn't block the report.

A worker in a repository with a recipe has a **Proof** tool in its pane, beside PR. It shows what
Gram recorded of each driver on the worker's committed head, never what the worker wrote: passed,
failed with Gram's reason, running, or not run on this commit, with the command, whether it is
required, how long it took, and whether it covers the change. Its count, "3/4", is over the drivers
that cover the change. Uncommitted files are named as left out of every run. The tab reads
`git.verifyState`; a repository without a recipe has no Proof tool at all.

Each driver's run gets an empty folder of its own in `GRAM_VERIFY_EVIDENCE_DIR`, beside the run's
log under Gram's data folder and outside any checkout, for the screenshots, videos, snapshots and
logs it wants a reader to see. It may list them in a `manifest.json` there,
`{"items": [{"file", "caption", "kind"}]}` with `kind` one of `screenshot`, `video`, `snapshot` or
`log`; without one, the folder's pictures and videos show by name. Proof shows the screenshots
under their driver, opening at full size, and names the rest. Only files directly in the folder
count, never through a link, at most 24 of them; a picture is read through `git.verifyEvidence` by
the name Proof listed, up to 5 MiB. The folder is emptied when the driver runs again and goes with
its log when retention removes that, and the budget counts both. Nothing in it goes in git, and it
shows what the driver chose to keep, never that it passed. A run on a joined machine shows none.

## Agents after Gram quits

Off by default. A new install's first run asks once, under **When you quit Gram** on the welcome,
on a machine that can keep them (macOS and Linux): **Stop them** is picked unless you change it,
and the answer is stored as `agents.keepRunningAfterQuit` when you leave the welcome, so it is
never asked again. Installs from before the question keep what they had and aren't asked.
**Settings → General → Running work → Run agents after quit** runs this machine's
host as a service of your user that outlives the app, the way a [joined machine's](MACHINES.md#the-background-service)
`gram-host` already runs. It takes effect when Gram next starts.

| Platform | Service                                                                        |
| -------- | ------------------------------------------------------------------------------ |
| Linux    | systemd user unit `~/.config/systemd/user/gram-local-host-<id>.service`        |
| macOS    | launchd agent `~/Library/LaunchAgents/io.github.ant1off.gram.local.<id>.plist` |

`<id>` comes from Gram's data folder, so a release and a checkout of Gram on one machine never
share one. Windows has no such service, and the setting isn't offered there.

While it is on:

- **Quitting Gram leaves its Claude sessions running.** A turn goes on to its end, and a terminal's
  shell keeps running. An approval, a question or a plan the agent asks for while Gram is closed
  waits for you, as on a joined machine. Gram's own tools (`gram` MCP) answer only while Gram is
  open: a call made while it is closed fails, and the agent sees why.
- **Opening Gram picks them up.** Each thread whose session is still there gets its turn back, under
  the same id. What the agent did while Gram was closed is replayed into the transcript, the reply
  in progress whole, and a request it is waiting on shows again. Nothing is opened afresh and
  nothing is run twice. The session's tools are pointed at the new Gram.
- **Quitting with agents still in it shows one notice:** "2 agents keep running. Open Gram to see
  them."
- **Settings says where it runs** ("Running as `gram-local-host-….service`, with 2 agent sessions
  that go on if Gram quits"), and **Stop now** ends it at once, after asking when sessions are in
  it. Turning the setting off stops it, and what is in it, when Gram next starts, and removes its
  files.
- **It never lingers.** It isn't started at login, only by Gram. With no Gram connected and nothing
  running, it ends after 10 minutes. If a session holds something Gram hasn't seen yet, such as a
  reply finished while Gram was closed, it waits for Gram to open, for up to 3 days. Stopping it
  ends what it started, as far as each platform can hold it:
  - **Linux:** the systemd unit's control group holds everything the service started, whatever a
    process does to its environment, session or parent. Stop is verified on that group: it succeeds
    only when systemd says the unit is inactive and its group is gone or empty.
  - **Every platform:** each start gives the service a random run token in its environment, which
    its agents, shells and tools inherit. Each start's token is kept, in Gram's data folder and in
    the registry below, until a stop or a later start (with the service not running) has ended that
    run's processes and verified it. A start that fails keeps them too. Stop then ends every
    process of yours carrying an outstanding token. It matches by your effective user and by the
    token as an entry of the process's environment, never by text in a command line, and checks
    each process's start time again right before each signal. A process list it can't read in full,
    on any pass including the one after SIGKILL, fails Stop and keeps the records, and Settings
    says to try again. Starts and stops of one instance are serialized by a lock.
  - **macOS:** launchd ends the job's process group. The token sweep then ends what left it while
    keeping the token. Not guaranteed: a process that both clears its environment (`env -i`) and
    leaves the job's process group (`setsid`), or whose environment `ps` can't read, can outlive a
    Stop. macOS offers no equivalent of a control group to hold it.
- **Releases may differ.** A Gram that finds an earlier release's host still running uses it, since
  between releases the host protocol only grows (see
  [machines on different releases](MACHINES.md#machines-on-different-releases)). When nothing of a
  thread is in it, Gram restarts it on its own release.

Codex sessions, sessions through a gateway profile and memory updates still run inside Gram and
stop when it quits. The host listens on a Unix socket in Gram's data folder
(`local-host/host.sock`, or a private folder under `$XDG_RUNTIME_DIR` when that path is too long),
in a folder only your user can open, and on nothing else.

**What it defends, and what it doesn't.** The host is protected against other users of the
machine and against anything unauthenticated or on the network: the socket's folder is yours
alone (0700), and the install's secret (`local-host/secret`, 32 random bytes, 0600) is readable by
you only. Before any of the host protocol, the app and the host each prove they hold that secret
with an HMAC over a nonce the other side chose. The secret never crosses the socket. Every frame
after that carries a MAC under a key derived from the secret and both nonces, over its direction
and its number in sequence. So a process that relays the handshake without holding the secret
can't add, alter, replay or reflect a frame: the connection closes on the first one that doesn't
verify, and an unproven connection never displaces the connected app. The host does **not**
defend against code running as you. Such code can read the secret, as it can already read the
CLIs' logins and the rest of Gram's data, and same-user programs are inside Gram's trust boundary.
Frames are authenticated, not encrypted: what crosses the socket (an MCP bearer token, say) is
readable to whatever can reach the socket. Only code running as you can, through a 0700 folder, and
that code is trusted, so encryption would add nothing. Gram refuses to start the host, or to use its
secret, when the socket's folder or the secret's is looser than 0700, the secret looser than 0600,
either belongs to another user, or either is a link. It never loosens or repairs them silently. The
service is told the secret file's name, never the secret. Starts and stops of one host are
serialized by a lock that is taken over only once its owner process is verifiably gone. Its environment file carries only `PATH`,
locale and XDG folder names, `CLAUDE_CONFIG_DIR` and Gram's own settings for it, never a token, key
or proxy address. Claude Code finds your sign-in where it keeps it, as it does from a terminal. Gram
keeps a record of the sessions it left running (`local-host/sessions.json`, readable by you only).

On macOS, Gram starts the agent through `launchctl` rather than as its own child: a process the app
spawns stays in the app's coalition, which macOS can end with the app. launchd goes on running the
definition it loaded, whatever the file says now. So Gram boots any job left by an earlier start
out first, and loads the rewritten one once launchd no longer has it.

On macOS the definition sits in Gram's data folder, not `~/Library/LaunchAgents`, and has no
`KeepAlive`, so launchd never loads or starts it at login: only Gram does.

Gram also keeps a registry of these services outside any data folder (`~/.local/state/gram/kept-hosts`
on Linux, `~/Library/Application Support/Gram/kept-hosts` on macOS), one file per data folder,
naming the service and its run token. A data folder that is moved or removed can't be reached by
any Gram again. Its service ends on its own 10 minutes after its secret disappears, whatever it is
running, and the next Gram to start, whichever data folder it uses, stops it (verified) and only
then removes its registry entry. A service whose data folder is still there is never touched by
another Gram, so a closed Gram's waiting approvals stay waiting.

To stop one by hand, find it in the registry (each file names its data folder), then:

```sh
# Linux
systemctl --user stop gram-local-host-<id>.service
# macOS
launchctl bootout gui/$(id -u)/io.github.ant1off.gram.local.<id>
```

Then end anything still carrying its run token (`GRAM_LOCAL_HOST_RUN=<token>` from the registry
file) and delete the registry file.

A session taken up on reopen has its Gram tools pointed at the new Gram. That is tried again every
second until the new Gram's MCP endpoint answers, which is a moment after it starts.

## Terminals after a restart

A thread's terminal that was still open when Gram quit, crashed, or lost the machine it ran on
comes back on the next start, in the same tab, folder and shell. It shows its last screen as plain
text (a full-screen program's last frame included) above a dim line, `── the program above ended;
this is a new shell ──`, and a fresh shell below it. The command that ran is never run again, so
a script's tab comes back as a plain shell.

What comes back is the terminal's kept tail: up to 256 KB of output, of which the last 1,000 lines
are shown. Gram keeps it in its data folder (`kept-terminals`, readable by your user only) while
the terminal is open, a second after new output, and deletes it when the terminal closes, its
program ends, or its thread closes. A terminal whose thread or folder is gone stays gone, and so
does one opened outside a thread. A joined machine keeps its own in its host folder.

## Workers after a restart

With **Resume workers on restart** on (Settings → Workspaces), a worker whose turn Gram's quit,
crash or update cut off is asked once to carry on when Gram starts again. That note lists the
outward steps Gram saw the cut-off turn start, so the worker doesn't push or comment twice:

> In the cut-off turn, Gram saw: pushed feat/mail (went through). `gh pr create` started at 10:44
> with no result: look at GitHub before repeating it. Other outward actions may have run that Gram
> doesn't see (`gh api` and other `gh` commands, scripts, other connectors and tools): check
> anything you did by other means before repeating it.

When it saw none, it says "Gram saw no push, pull request or reply in the cut-off turn", with the
same caveat: it never says nothing outward ran.

What Gram sees: each push, pull request create, merge or close, release, workflow run and other
`gh pr` command GitHub reacts to, by the outward gate's reading of a shell command, and each call
of Gram's own `merge_when_ready`, `set_auto_merge`, `pr_reply_to_thread`, `pr_resolve_thread`,
`pr_request_rereview`, `rerun_failed_jobs`, `report_issue` and `reply`. Each has when it started
and whether it went through, failed, was refused or got no result. Its result is "started; result
unknown" when the call's clean exit can't speak for it: a line that runs more than one command
(`git push 2>&1 | tail`, `git push; gh pr create`), a command the harness moved to the background
(which the restart then stopped), or a dry run (`--dry-run`, `git push -n`). A `gh pr merge` that
exits cleanly is never called merged, since it may only have queued the merge, and `gh pr merge
--auto` is named as asking GitHub to merge when ready. A push names its branch only when the
command does.

Claude Code, and Codex while it asks Gram about every command (Allow all under the outward gate),
write each such shell command to a log on this machine and flush it to disk before letting it run:
one small append and fsync per outward command, a few milliseconds on an SSD. Claude does the same
for Gram's own outward tools; on Codex those are recorded as they stream, not before. So a crash
between the start of a push and its first output still leaves it named, as started with no result.
Once a write to the log fails, the session writes no more to it, and its turns fall back. Gram
keeps the rest in `outward-turns.json`, also flushed at each change. Both live in its data folder,
readable by your user only, and keep a command's program, subcommand and named branch but never the
rest of its line. A turn's entry in `outward-turns.json` goes when the turn ends while Gram runs;
the log grows by a line per outward command until the next start reads and removes it. Archiving
the thread removes both.

The note falls back to asking the worker to check its worktree, git history and GitHub when Gram
can't vouch for the turn: no record (lost, unreadable or from an older Gram), a session on another
machine, a session that didn't log each outward command before running it (Codex outside Allow all
under the gate, Antigravity), Grok Build, a turn that handed work to a subagent whose
calls its harness doesn't stream to Gram, or a session Gram left running in its host when it quit.

Source: [the record](../packages/server/src/runtime/outward-turns.ts),
[the log before a command runs](../packages/agents/src/outward-log.ts),
[the note](../packages/server/src/orchestration/cut-outward.ts).

## Worktree storage and cleanup

Settings → Storage lists every known repo's linked worktrees in five groups: in
use (an open thread holds it), idle, removable (PR merged or closed, or HEAD in
the base branch, with nothing uncommitted or unpushed), kept (uncommitted or
unpushed work, or locked) and not made by Gram (outside `<repo>/.worktrees/`).
"Clean up inactive" computes its list and size first, then asks once; unknown
activity never counts as inactive. Branches are always kept, so a thread's restore
can bring a worktree back. A worktree with work at risk, or one Gram didn't make,
is removed only after a confirmation naming it, and is kept if more work appeared
than that confirmation showed. Right before each removal the server reads the
threads and git again; a locked worktree is never removed. The foreign group's
prune only runs `git worktree prune` for registrations whose folder is gone.

The sweep is on unless turned off and covers every thread kind except
orchestrators; workers only while workspaces are on, and other threads only in
`<repo>/.worktrees/`. A merged thread's clean,
pushed worktree is removed about ten minutes after the merge; otherwise the free
and remove day counts apply. The close dialog pre-ticks removal for a clean,
pushed worktree. Each cleanup tells affected workspaces one quiet digest line
(`Cleaned 3 worktrees, 1.2 GB.`), carried by the next digest without waking the
orchestrator.

Source: [storage](../packages/server/src/git/storage.ts),
[sweep](../packages/server/src/git/worktree-gc.ts),
[Storage page](../apps/web/src/settings/storage-page.tsx).

### Old tool outputs (Labs)

"Cut old tool outputs" on the same page is off until turned on, and what it cuts is gone for good.
It is for a database in a file on this machine; a server with a kept store never runs it. Hourly,
each closed-down (`cold`) thread left for 30 days, or 2 if another thread started it, has every text
over 400 characters in its tools' answers cut to the last 300, and inline pictures removed. A
subagent's messages in any thread are cut after 2 days. What people and agents wrote, each call's
name, input, state and exit code, and the answers of Gram's own tools, questions and subagents stay.
Search then finds the first 500 characters of those calls' inputs. Resuming a thread is unaffected:
the agent reads its own session file.

SQLite reuses freed room but keeps the file's size. So once a fifth of the file and at least 100 MB
is empty, nothing works, no thread was used for an hour and the disk has room for two more copies,
Gram writes the database anew. Every other write waits until that is done: about a minute for 3 GB.

`GRAM_HISTORY_READ_LOG=1` logs how old the messages and tool outputs that windows ask for are, with
their sizes and no text or ids.

Source: [the sweep](../packages/server/src/outputs/old-outputs.ts),
[what is cut](../packages/server/src/outputs/shorten-output.ts),
[the read log](../packages/server/src/runtime/history-read-log.ts).

## Browser, notifications and dictation

The Preview tab opens your app's dev server, a Markdown or HTML file, or any web page you type
(`example.com` opens as https), and follows links within a web page. `file:`, `javascript:`,
`data:`, `chrome:`, `devtools:` and other schemes never open. A new window, and a local page's link,
script or redirect off loopback, go to your browser through the link question: only the address
strip opens a web page in the pane, so an agent's local page can't send it into your sign-ins. Each thread's page lives in one of two sessions of Gram's own, kept in memory, sharing
nothing with the app's session, its launch cookie or your browser, sandboxed and without Node, with
every permission, download, client certificate and external-app launch refused:

- **Local**: loopback pages and every page an agent drives. It loads nothing off loopback but what
  an agent was allowed (below). Its pages have no WebRTC, in any of their frames: WebRTC looks up
  the names a page hands it past every other control here, which would let a page send data out in
  DNS queries. The Preview tab's WebRTC switch gives it back to a page at an address you typed in
  the address strip, for that address's origin only. It is not offered on a page an agent or a port
  chip opened, a file preview, Gram's own origins, a page an agent drives or was handed, or while
  the thread's agent works. The page is made again in a session of its own, empty each time, so
  nothing another local page left there (a service worker, storage, cache) is served into it.
  Anything else opening in the thread, an agent taking the page, the page leaving that origin, or
  a turn of any agent working in that folder (the thread's own, another thread's or a worker's on
  the same folder, a folder inside it or one around it) makes it again without, and the switch
  stays off while one works. While it is on, every script that origin serves has WebRTC, including
  code any agent working in that folder wrote into your app (a hot reload, a restarted dev server,
  or another server an agent bound to that port) and whatever a process an agent left running
  serves there, which starts no turn and doesn't end the switch. Turn it on only for an app you
  are testing yourself.
- **Web**: the pages you open anywhere else. No agent ever reads or drives one; when an agent
  starts browsing in that thread, your page there closes for a fresh one of its own, so what you
  sign in to on the web stays yours. Pages on the internet share one web session, which never
  reaches loopback (Gram's own server, your dev servers) or a private network, whatever asks: a
  link, form, redirect, script, frame, subresource, WebRTC or preconnect. A public name pointed at
  a private address is refused like the address. A page you open on your private network, by its
  address or a private name (`nas.local`), gets its own private web session for that thread and
  that host and port, which reaches no other private place: not another address, port or name,
  whatever asks, a frame, WebRTC or a preconnect included. Another private place takes typing it;
  a link to one goes to your browser through the link question. A public frame there doesn't
  load, and a link to the internet opens in the shared session. A public name that resolves to a private address (split-horizon DNS)
  opens nowhere in the pane. Each web session's connections go through a proxy of its own, which
  looks each name up once and connects only to the addresses it checked; it answers only its own
  credential, made at each launch, so no other program on your computer can use it. The system
  proxy isn't used, so on a network that requires one, web pages don't load in the pane. WebRTC
  there uses no UDP, and its TCP goes through that proxy too. When the pane closed your web page
  for newer threads', it re-opens it by the shell's own token for that page and at the address the
  shell recorded; once anything else opened in the thread, such as an agent's page, it doesn't.

A Markdown or HTML file an agent writes gets a card under the message, whose Preview shows it in
the Preview tab. From a worker open in the right pane, which has no Preview tab of its own, it opens
in a window over the app, with Open in tab to move it to the worker's Preview tab; the Preview tab's
Pop out does the reverse. Either reads the file where the thread's folder is, on this machine or the
one the worker runs on, through the same reads as Files: only the thread's folders and files its
own calls wrote, never a credential. Both read the file again after each change the agent makes to
it. When the file is gone from the folder (the agent switched branch or removed it) or its machine
can't be reached, they show what the agent last wrote, from the conversation, and say so. An HTML
page on another machine shows as its source.

Agents can't open a web page in your Preview tab with `show_panel`, which stays on loopback; they
browse with the tools below, under their own approvals.

Browser Preview/support observations are passive; inspection and capture use
explicit app tools. Access, host/action approval and document freshness checks
remain authoritative at dispatch and delivery. Missing metadata is unavailable;
a failed read is unknown and may be retried read-only. Neither observation grants
browser capability. Native page access keeps private-network, sign-in, credential and
per-host restrictions.

Agents drive their Preview page with `browser_*` tools: navigate, snapshot (with an
interactive filter, depth, ref subtree and character limit), find, text, scaled
screenshots, click (double/right), type, form input, any key with modifiers and a
repeat, hover, wheel scroll and scroll-to-ref, drag, bounded waits, and viewport
size, colour-scheme and phone emulation. `browser_batch` runs up to 20 of them in
order, stopping at the first failure and after any step that asked the user.
Every input keeps user takeover, per-host approval, the per-submission card,
held public writes and the worker loopback limit; a key that may submit a public
form is asked about and pressed once.

On local pages only, `browser_evaluate` runs an expression in the page and
`browser_network` lists its requests and reads their bodies; both are refused on
public pages. `browser_save_screenshot` (PNG) and `browser_record` (GIF) write
evidence inside the thread's own folder only. Input tools take an `actionSummary`
the Preview header and transcript show. `preview_start`, `preview_list`,
`preview_stop` and `preview_logs` run a project's dev servers by name from
`.gram/launch.json` (or `.claude/launch.json`): each start names the exact command
on a card first, takes the next free port, and stops with its thread.

### The agent browser without the desktop app

Where Gram runs as a server alone, as [in Docker](DOCKER.md#the-agent-browser), the same
`browser_*` tools drive a headless Chromium on the server instead of the Preview pane. The server
forks a browser host (`GRAM_HEADLESS_BROWSER`, the path to
`packages/shell/src/modules/agent-browser/headless-host.ts`, or in the image
`/opt/gram/headless-host.mjs`), which runs the pane's own code and
rules over Chromium's DevTools Protocol, so approvals, takeover, the per-submission card and
evidence work as in the app. Without that variable the tools answer that there is no pane, as
before.

That browser reaches the server's loopback only: an agent's dev server there, never the internet
or a private network. Chromium starts with every connection sent to a closed proxy, with loopback
alone exempt (its usual exemption for link-local addresses, where a cloud's metadata service
lives, is taken away), so `127.0.0.1`, `[::1]` and `localhost` load and no other loopback
spelling does. No name but `localhost` resolves, so nothing a page writes leaves in a DNS query.
A page here gets no WebRTC, and if it found some, WebRTC may use that proxy or nothing, so it
sends no UDP. Each of the
page's requests is also paused and put to the pane's rules, then to the Preview's local-session
rules; a worker's requests get the local-session rules. A page's script can't open a window, and a window that opens all the same (a link, a shifted click) is closed at once, since no command drives it; its first request may still reach loopback, and nothing else. A `browser_navigate` anywhere else is refused
before any card, and a navigation the page itself starts off loopback ends where it began.

A thread whose session runs on another machine reaches that machine's loopback instead, so
`localhost:3000` is the dev server the thread started where it runs. A browser started without its
sandbox (`GRAM_BROWSER_SANDBOX=0`) opens no page for such a thread, since its pages are less trusted
than the server's own agents', unless `GRAM_BROWSER_UNSANDBOXED_ELSEWHERE=1`. This needs the machine's
host to name the `loopback-tunnels` feature; with an older host the page reaches the server's
loopback, as before. The server keeps one SOCKS5 listener on its own `127.0.0.1` for each such
thread (32 at most), and the thread's browser context sends every request there, loopback's
included. The listener passes on only a connection to `localhost`, `127.0.0.1` or `[::1]` at a
port from 1024 up, and carries it to that machine's own loopback through its host
(`host.loopback.*`). The host refuses anything else too. Nothing new runs on the other machine,
and every rule above still applies in the server. Chromium sends a SOCKS proxy no password, so
while a listener is open, any process on the server's machine can reach that machine's loopback
ports through it, and nothing more. The desktop app's Preview pane still reaches only the
computer it runs on.

Each thread's page is a browser context of its own, sharing no cookies or storage. Four threads
keep a page at once; the one whose last command is oldest closes for the next, never one with a
command running. The profile is a fresh temp
folder, removed when the browser stops. The browser starts on the first command and starts again
on the next command after it stops. Neither the browser host nor Chromium gets the server's
environment: only the paths, locale and font settings, and the variables below. A load whose server doesn't answer in 30 seconds is stopped. A page's `alert`, `confirm` or `prompt` is dismissed, since nobody is there to answer it. A page that stops answering for 40 seconds, such as one whose script loops, is closed, and the next command opens a fresh one. One multicast DNS query can still leave the machine when a page hands WebRTC a `.local` name, carrying a fixed name and nothing of the page's. Recording (`browser_record`) needs the desktop
app's image decoder and doesn't work here.

You watch that page in the thread's Preview tab, in a browser tab or any window with no Preview
pane of its own: the tab shows the page live from the server, with the agent's latest action above
it, and comes up by itself when the agent browses. A click, a key or a scroll in the page takes it
over, as in the desktop app: your input goes to the page, and the agent's next input is refused
until it has the page again. It gets the page back when you press **Hand back**, when you have sent
nothing for 20 seconds, or when you close the tab. Back, forward and reload in the strip are yours
too. The address is shown, not typed: the tab shows the page the agent opened, and opens none of
its own. File uploads and sound don't cross.

Keys reach the page as you type them, with two limits. Only a keyboard's ordinary keys are sent,
so the browser's own shortcuts never are: no function, media or browser key, nothing with Alt that
types no character, and Ctrl or Cmd with no key but the editing ones (select all, undo, redo,
moving and deleting by a word or a line). Nothing you press opens a window, the developer tools or
a print dialog on the server, and a window of the browser's own that opens all the same is closed
at once. And copy, cut and paste aren't sent, by their shortcuts, their own keys or the middle
mouse button: the server's browser has one clipboard and one selection that every thread's page
shares, and yours stay on your machine. Shift+Esc puts the keyboard back in the strip, so the page never traps it; a mouse button
or a key still held when the page goes back to the agent is let go first.

The frames are JPEGs of the page as it repaints, twelve a second at most, sent only while someone
watches (`browserView.subscribe`); input goes back as `browserView.input`, which the browser host
checks before it reaches Chromium. Only a member calls these, never a viewer. A desktop app
connected to a server that runs its own browser still shows its own Preview pane, not the server's
page.

| Variable                             | What it sets                                                                                                |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `GRAM_HEADLESS_BROWSER`              | The browser host the server forks; unset, there is no browser                                               |
| `GRAM_BROWSER_EXECUTABLE`            | The Chromium or Chrome the host starts                                                                      |
| `GRAM_BROWSER_SANDBOX`               | `0` starts it without Chromium's sandbox, which a container's user can't use                                |
| `GRAM_BROWSER_UNSANDBOXED_ELSEWHERE` | `1` lets a browser without its sandbox open pages for threads on other machines, which it otherwise refuses |

### Pinned pages

An HTML page an agent drafts in its folder and shows in the Preview tab (`show_panel`) can be
kept. A page meant to be pinned builds its content with DOM APIs, never `document.write` or
`document.open`, which throw once it is pinned (below). **Pin** in the Preview tab's strip keeps
one: it copies the page's folder into Gram's state on this computer
(`<data dir>/pages/<workspace>/`), as Docs are kept, and opens it in the **Pages** tab,
which the panel shows while the workspace has a pinned page.
Only you pin, show a newer version or unpin; no agent tool does. Nothing done in the worktree
afterwards changes what you pinned. A pinned page is a bundle: its folder, with a `manifest.json`
at its root naming the entry file and the data the page declares it reads, which is none for now.
A folder of more than 400 files or 32 MB, deeper than 8 folders, or whose own `manifest.json`
names another entry or declares a read isn't pinned. Dotfiles, credential files and links are left
out. Only a page in the thread's own folders, on this computer, in a workspace, can be pinned.

An agent offers a new version with `offer_page_version`, which copies its file's folder the same
way. The page keeps showing your version, with "Newer version from … · Show it" under its header,
until you press Show it. A later offer replaces one you haven't shown.

Gram's header above the page names it and the thread that made it; the page draws nothing of the
app's. It runs in a session of its own, `gram-pages`, kept in memory and hardened like the
preview's, which no agent reaches: the browser tools and `show_panel` refuse its address, and the
Preview tab's local session never loads it. Its page listener, apart from the preview's, serves
each pinned version under a token of its own, and the session loads that page's own files from it
and nothing else: no other page's, no other origin, no network, socket or WebRTC, no
app IPC or bridge. The page runs sandboxed at an opaque origin, with no cookies, storage,
popups, forms, dialogs or downloads, and can't navigate off its own files. Both the listener and
the session put that policy on every response, so neither alone keeps the page in. The page's
frames run one preload first, which exposes nothing. Chromium lets a page with your click write
the clipboard whatever the session allows, so the guard promises this much: the page can't write
the clipboard by script (its copy, cut and paste commands are refused, whatever names them), and
can't see or change the clipboard's data when you copy, cut or paste. Its handlers don't hear the
`beforecopy`, `beforecut` and `beforepaste` events or the copy shortcut's keydown (Ctrl or Cmd+C,
Ctrl+Insert), so it can't move your selection just as you copy. It doesn't promise that what you
see is what you copy: a selection that spans text the page hid (styled away or off screen) copies
that text too, as in any browser, and the page can still move the selection at other moments.
Nor does it cover the cut shortcut (Ctrl or Cmd+X, Shift+Delete), whose keydown the page still
hears, or dragging text out of the page, whose `dragstart` handler can set what is dragged.
So that nothing gets ahead of the guard, a pinned page can't replace its own document:
`document.open`, `document.write` and `document.writeln` throw, so agents build pages with DOM
APIs (`offer_page_version` says so). A `srcdoc` child the page makes runs the guard too. A child
it makes by script at `about:blank` gets no preload; the sandbox's opaque origin is what keeps the
page from scripting it.

### Your own browser: Claude in Chrome and Codex computer use

The Preview pane is Gram's own browser. A thread can also be given **your** browser, with your
sign-ins, for work only a web console can do (an OAuth app's settings, a cloud project, a
tailnet's admin page). Every consent is off by default, and each one is separate:

- **Per agent**, under Settings → Agents → Your browser: **Claude in Chrome** for Claude threads,
  **Codex computer use** for Codex threads (`agents.claudeInChrome`, `agents.codexComputerUse`).
- **Per scope**: a plain thread gets it only when you give it with ⌘K on the thread (**Lend it your
  browser**, `thread.setBrowser`). Under Settings → Workspaces, **Orchestrators use
  your browser** (`workspaces.orchestratorBrowser`) gives it to orchestrators, and **Give workers
  your browser** (`workspaces.workerBrowser`) lets an orchestrator pass `browser: true` to
  `spawn_worker`. A spawn that asks without those consents starts without it, and its result says
  why.

While a session that was opened with the browser runs, the chip also says when it isn't ready,
from that session's own MCP servers: **Your browser isn't ready** when Claude in Chrome's server
is listed but not connected, or when a Codex session has no computer-use server or one that
failed. It says nothing before such a session runs, or when Claude Code doesn't list the server.

These are user-only settings: no agent can turn one on through `settings_propose`. Gram reads them
again at each session open, so a change applies from a thread's next session. Giving or taking it
with ⌘K reopens the session once it is idle. The pane header shows what the server says the
thread's next session gets (`thread.browserStatus`): **Your browser** while it has it, **Your
browser isn't ready** while its session can't reach it, **Browser held back** while a consent
holds it back, and **Browser not available** where its session can't have
it at all: a Codex thread in Gram's own Codex home, a thread on a gateway, or one started from a
profile. The home is the one the thread's next session actually opens in, from the same resume
plan: a fork that hasn't run yet resumes its source session in the source's home. There ⌘K's lend command is dimmed with the reason, and `thread.setBrowser` refuses it. A
dream never gets it.

**Claude.** A session given the browser starts with Claude Code's `--chrome`. There is no Agent SDK
option for it, so Gram passes the flag through `extraArgs`. Every other Gram session starts with
`--no-chrome`, so Claude Code's own "Enabled by default" setting or `CLAUDE_CODE_ENABLE_CFC` never
reaches a thread you didn't give it. A session that doesn't say is held off too. A session runs
in this machine's or a joined machine's gram-host only where that host names the `browser-policy`
feature: an older host would drop the denial and run the CLI's own default. This machine's older
host leaves its sessions to the server, and a joined machine's older host is refused until Gram is
updated there. It needs the Claude extension installed and connected in
Chrome, and a claude.ai sign-in: a thread on a gateway or an API key doesn't get it. Its tools are
`mcp__claude-in-chrome__*`. Under a workspace whose outward gate asks about everything
(supervised), Gram asks before each action in the browser (click, type, navigate, run script,
upload, open or close a tab). The read-only tools don't ask: page text, find, console, network,
tabs. Under the publish gate, Gram can't tell a click that merges a pull request from one that
doesn't. There, the permission mode and the extension's own site permissions decide.

**Codex.** Computer use comes from the plugins the ChatGPT app installs in your own Codex setup
(`unified-computer-use@openai-bundled` serves `cua_repl`), plus the `node_repl` server it writes to
`~/.codex/config.toml`. Without the consent and the grant, Gram turns those plugins off in the
thread's config, along with each computer-use server your config has. Your other plugins and
servers are left as they are. It works only in threads that run in your own `CODEX_HOME`: threads
under an outward gate run in Gram's own Codex setup, where plugins are off. Codex computer use
also needs the ChatGPT app.

**What Codex reaches.** Under the Codex switch, three more choose what a Codex thread given the
browser keeps: **Codex in your Chrome** (the ChatGPT extension), **Codex in ChatGPT's browser**
(the browser inside the ChatGPT app) and **Codex in Mac apps** (`agents.codexChrome`,
`agents.codexInAppBrowser`, `agents.codexMacApps`). Each is kept unless you turn it off, and all
three off is the browser not given. For one turned off, Gram turns off its skills plugin in the
thread's config (`chrome@openai-bundled`, `browser@openai-bundled`, `computer-use@openai-bundled`).
Without Mac apps it also sets Codex's own `computer_use.default_app_access` to deny, and with
neither browser, `browser_use.default_origin_policy` to deny. One runtime (`cua_repl`) serves all
three, so with one browser kept, turning the other off takes away its skills and not the runtime.

**Sites and apps.** Two lists in the same group limit what a lent browser may act on: **Allowed
sites** (`agents.browserSites`, each a host such as `github.com`, matched exactly) and **Allowed
Mac apps** (`agents.browserApps`, each a bundle id such as `com.apple.Safari`). Empty means no
limit. For a Codex thread, Gram sets Codex's own policy in the thread's config: every site denied
but the listed ones (`browser_use.default_origin_policy` and `browser_use.origins`), and every app
but the listed ones (`computer_use.default_app_access` and `computer_use.macos.bundle_ids`). A
Claude thread is refused when a Claude in Chrome call opens an address on another site. A link it
clicks on a listed site can still lead elsewhere, so the extension's own site permissions remain
the backstop there. Claude in Chrome reaches no Mac apps.

A workspace can carry lists of its own, in its settings under **Connectors** (`browserSites` and
`browserApps` in its charter). For that workspace's orchestrator and workers, a list of its own
takes the place of the user-wide one, sites and apps each on their own; left empty, the user-wide
list applies. Only the user edits them: no agent can change either through `settings_propose` or
`workspace_update`.

**Ask before each action.** With **Ask before each action** on (`agents.browserAskEachAction`),
a thread given the browser asks first whatever its workspace's gate. A Claude thread asks before
each Claude in Chrome call that acts (reads such as `read_page` don't ask), as it already does
under a workspace that asks before anything leaves the machine. For Codex, and for the extension's
own prompts on Claude, a permission prompt card then offers only a one-time yes.

**Permission prompts.** When a computer-use or other MCP server asks a yes-or-no question
before it acts ("Allow ChatGPT to use Safari?"), the thread shows it as an approval card. A Codex
thread's card offers this session or always only where the server offers them. A Claude thread's
offers this session, which Gram remembers for that session by server and message, since Claude
Code passes on no grant of its own. Under an outward gate that asks about everything, either
card is for the one use. A prompt that needs more than a yes or no (a form's own fields, a link,
a verification) is declined with a notice.

**A broken `computer-use` server.** An old copy of Codex's standalone computer-use client in
Claude Code's config has a relative command (`./Codex Computer Use.app/…`). Claude Code starts
every stdio server in the session's folder, so that command fails with ENOENT in every Claude
session. Even started by its full path, the standalone client times out at bootstrap without the
Codex app's service, so remove it (`claude mcp remove <name> -s user`); Claude threads use Claude in
Chrome. Settings → Connectors' copy to another agent now makes a command relative to an absolute
`cwd` absolute, and asks for the full path when there's no absolute `cwd` to go by.

**Present, not just focused.** Gram counts you as there only while a window is on screen,
focused and touched (a key, a click, a scroll, the pointer moving) in the last 3 minutes, and, in the
desktop app, the system doesn't say the machine is asleep, locked, switched to another user or
idle. Only then are asks and alerts kept off the desktop, a red build counted as seen, and a thread
counted as looked at. Walk away with Gram in front and an ask raises its notification as usual;
one that came in the minutes before you left without touching the window is raised then. The
time away counts from your last input, so **Since you left** and the "New" line cover it, and
both are worked out again when you come back.

Notifications retain sanitized history and quiet startup diagnostics; saved
notifications omit sensitive runtime details. Dictation is on unless turned off in Settings → Voice
(`voice.enabled`; until November 2026 it was `experimental.voiceInput`, which migration
`0019_graduated_settings` moved). Nothing is downloaded at install: the first dictation fetches
the speech model, its size and progress shown under the composer with Stop, then, in Accurate
mode where the memory allows, the Accurate models, with dictation working Live meanwhile. Only
then is the microphone asked for, by the OS's own prompt. It runs locally with NVIDIA Nemotron
through sherpa-onnx, from a verified download, and inserts draft text only. English is supported. The microphone opens on
a press and closes with its stop, unless the opt-in Keep microphone ready holds it for 2 minutes
after a composer's focus or the last dictation, with the moments before a press in memory only.
Its key is Right ⌥ held on macOS and Ctrl+Shift+Space elsewhere, rebindable on the Voice page or in
Settings → Keyboard (one binding in `keybindings.json`) to a chord or one modifier held alone, Fn
included where the app sees it. Held alone, it works anywhere in the window and dictates into
the composer in use: a tap or a press with another key discards silently, and a double tap keeps
listening until the next press. Synthesised tones mark the start and the stop.
When the microphone goes away during a dictation, unplugged say, the dictation stops, keeps the
words it heard and says so.
In Accurate mode (the default where the models are downloaded) each pause also runs NVIDIA
Parakeet TDT over the utterance, its silence trimmed by Silero VAD, and commits that text with
punctuation in place of the live words; Live commits the streaming text alone.
Each committed utterance, never the live words, is then cleaned up, with a switch per rule on the
Voice input page, all on by default: filler words such as "um" and "uh" leave, "new line" and "new
paragraph" become line breaks, and spoken symbols become characters ("foo underscore bar" is
`foo_bar`, "src slash index dot ts" is `src/index.ts`). After "a" or "the" a symbol's word stays a
word, and "literal" before one keeps it as spoken.
Committed text then spells names the way the code does: with Use this project's names on (the
default), "use dictation dot ts" becomes `use-dictation.ts`, from the thread's tracked file and
folder names, exported symbols, branches and thread titles, read from git on this computer, capped
at 3,000 and read again when the commit or index changes. Settings → Voice → Your words adds
the user's own terms with "sounds like" spellings. Names made only of everyday words, and single
common words, are never replaced unless listed as a spelling.
Native loading does not prove
microphone or recognition quality; see [verification](VERIFICATION.md#manual-provider-and-dictation-checks).

Source: [browser bridge](../packages/server/src/browser),
[notifications](../apps/web/src/stores/notifications.ts),
[speech module](../packages/shell/src/modules/speech).
