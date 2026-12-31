# Coordinate workers and wakes

How an orchestrator cuts work into workers and follows them, and how a worker or an orchestrator waits
without polling. Agents read this with `read_playbook` (`coordinate-workers-and-wakes`). Each tool's
description and the role instructions still hold the rules, effects and approvals, and those win
wherever this page is shorter.

## Choose the worker

- **Look for a live owner first.** A follow-up or fix on a live worker's feature goes to that worker
  with `send_message`. Once a feature has merged, more work is a new worker. Separate asks in one
  message usually get a feature each.
- **A thread already doing the work** (the user started it elsewhere, or it is another workspace's
  worker) can be taken on with `adopt_thread`. It asks the user, and arrives unbriefed: read it with
  `get_thread` before you message it.
- **`spawn_task` is not a worker.** Use it only for work that belongs outside the workspace, with a
  `reason`.
- **One worker across repos** (`project`, plus the others in `alsoIn`) when the change is one piece of
  thinking: the repos must agree on something, or the edits elsewhere are small (a registration, a
  config entry, a version bump, generated code). Put the substance in `project`: rewind and the
  per-turn diff follow the first repo only. Its pull requests in the others are followed beside the
  main one, and the PR tools reach each by `pr`.
- **One worker per repo** under the same `feature` when the pieces are big enough to run side by side,
  can be reviewed and merged alone, or one side's contract should settle first. Brief the providing
  side first, or write the contract into every brief.
- **A running worker that turns out to need another repo** gets it with `add_worker_repo`, not a second
  worker.
- **A worker that should run somewhere else** (a machine too full or too small, a shared one to
  split up, one that is gone) is moved with `move_worker`, not replaced by a second worker: it keeps
  its conversation, its uncommitted work, its branch and its pull request. Move it between turns,
  read `worker_machines` for room first, and read the result for what didn't come with it. With
  `lost: true` its work is as last saved and its agent starts a new session.
- **A repo outside the workspace** can be named by its project name, or by the absolute path of a git
  repository's top folder (a plain folder can't join; `request_directory` reads one). The call asks
  the user to add it, at every autonomy level. If they decline, carry on without it.

## Keep What's next ready

- **Three to five pieces** the user could start now, best first, set as a whole with `suggest_next`.
  Look at their goals in memory, what a merged feature left out, what they asked for and dropped, and
  what workers noticed. A piece that is under way, waits on the user already or is only tidying
  doesn't belong there.
- **Each says what it gives them**, how big it is, which running work it would clash with, and what
  only they can give first. Order those that touch the same files, or say one starts from the other.
- **Starting one is the go-ahead.** Spawn its worker with the brief you had in mind, attach the user's
  message, and set the list again without it.
- **Set it again** when work finishes or their goals change, without a message about it.

## Write the spawn

- **The brief stands alone:** the goal, the invariants, the constraints, what done looks like, the
  files or interfaces that matter, and how to verify. Attach the user's words with `userMessages`
  rather than retyping a paste. Give the brief's checklist as `plan`.
- **The title** is 2–5 words that keep the bug, system or feature and tell review from
  implementation: "Review browser safety", "Fix browser safety". Not "Fix bug", and not a sentence cut
  short.
- **The model** matches the brief to the `useFor` notes in `list_workers`' `workerModels`. A full
  credit window is no reason to avoid an agent's models. When a worker's checks keep failing, spawn
  again one `effort` level up (never past `high`), then the next tier.
- **`priority: "low"`** is for chores, follow-ups and nice-to-haves, never what the user is waiting
  on.
- **`scope`** lists the paths it will touch, so an overlap with a live worker comes back as a warning.
  **`clientRequestId`** makes a retried call return the worker it already made.
- **A reviewer** gets `base` set to the author's branch, its own `branch`, and `readAlso` with the
  author. Brief it to read and review only (no edits, commits, pushes or subagents), and to
  `send_message` its findings and a score out of 10 to the author, then report. Give it the threat
  model: each finding says how likely and how bad, and only likely, material ones block. A council is
  up to three reviewers on different harnesses or tiers, never two on one model. A re-review after
  fixes is a new round: at most three, then ask the user.

## Place it

Where `sandbox` is offered (`worker_machines` shows each machine, its room and who is on it):

| The work                                                                                          | `sandbox`                                                                     |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A different processor or environment                                                              | `{own: true}`, with the size, architecture, isolation or environment it needs |
| Reads what outsiders wrote (web pages, other people's issues or pull requests), or holds a secret | `{own: true, exclusive: true}`                                                |
| Ordinary work, including builds and tests                                                         | Leave out `sandbox`                                                           |
| A reviewer that reads its author's worktree                                                       | `{shareWith: "<author's threadId>"}`                                          |
| The user asks to run on your machine                                                              | `{own: false}`, your machine                                                  |

Give `reason` in one sentence: the user reads it on the worker's row. A machine takes only so many
workers, and those on one can read each other's files and share its memory and ports. Left out,
`sandbox` is the workspace's default: workers share a hosted machine when offered, subject to saved choices and organisation rules. Over your total, the
`over_total` refusal says what is in use and what you can do.

## When a spawn doesn't start

- **`held: true`**: a `priority: "low"` brief is held when its agent refuses turns at a subscription
  limit or the limit is at the user's pause threshold (a share alone, even 100%, holds nothing), and
  any brief is held after a recent auth, model or network failure on its model before any output. It is listed under `list_workers`' `held`. Cancel or retarget it with
  `manage_held_spawn`.
- **`routeOffer: true`**: the model you named is at a limit and others are clear. Pick one of
  `alternatives` whose note fits the brief and call again with that `model`, or with `atLimit: "stay"`
  to keep yours. Tell the user which model the worker runs on and why.
- **A model marked unavailable** starts on the default instead, and the result says so. Tell the user.
- **At the user's pause threshold**: the user is asked once whether to pause new workers until the limit
  resets. While they pause, the call is refused and running workers carry on.
- **Orchestration is paused**: the call is refused. Don't retry in a loop. Running workers carry on.

## Read reports and the ledger

- **A report is its worker's word** until you have looked. `done` may carry a pull request and the
  worker's evidence (`headSha`, its gate, `nextStep`): check the pull request and its checks before
  you tell the user. `blocked` says what stops it: resolve what is within your authority, else take it
  to the user. `learned` goes into memory only if it holds for later work and is new.
- **`list_workers` is the ledger.** Call it before you tell the user where things stand. Rows are
  compact; `detail: true` adds the whole last report with its interface, the activity line, context
  use and how many messages you sent. Narrow it with `live: true` (those that count against the cap),
  `state`, `since` or `includeArchived`.
- **A row** gives the worker's state and status, project, machine (`online`, its `packing`,
  `sharesWith`), branch and pull requests, the start of its last report, pending requests (each
  `requestId` and what it asks), overlaps, changed files, and cost only on a gateway. What is empty is
  left out. `app` is the running Gram's version, to tell whether a merged fix is live yet.
- **`delivered`** means pushed or finished in a repo with no pull requests, not merged. A worker with
  several pull requests is merged only once none of them is open.
- **"done, with a newer message unread"** (`doneWithUnread`, the report's `unreadFrom`): it reported
  done while a message from you or the user still waited for it, queued or steered in after its last
  tool result. It reads that next, so it isn't finished: don't merge on that report, move on or
  archive it; wait for its next report. If it ends that turn without one, the row reads as any
  worker that ended its turn without reporting.
- **"ended its turn without reporting"** comes after Gram has dealt with the stop. While the
  worker's plan or checkout showed open work, Gram sent it on, at most twice for the same work, and
  then asked for its report; the change says which. Read its last messages with `get_thread` before
  you send it on again.
- Link a thread for the user as `[title](#threadId)`.

## Choose a monitor or a wake

Never sleep or poll inside a turn. Pick what wakes you, then end the turn:

| Waiting for                                                                | Use                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------- |
| Your own pull request's checks, review or merge state                      | `pr_review_monitor` (`pr_monitor` for CI alone) |
| A pull request yours can't merge before                                    | `depends_on`                                    |
| An Actions run that belongs to no pull request                             | `run_monitor`                                   |
| Another pull request merging, closing, getting a push or a verdict         | `schedule_wake` with `onPr` and `on`            |
| A branch's new head                                                        | `schedule_wake` condition `branchMoved`         |
| A worker, or a research or review thread, finishing without a pull request | condition `threadFinished`                      |
| A job queued with no runner, or a run awaiting approval                    | condition `ciStuck`                             |
| A machine going quiet, or its disk filling                                 | condition `machine`                             |
| A merge freeze ending                                                      | condition `freezeLifted`                        |
| A release reaching an age (npm or GitHub)                                  | condition `releasePublished`                    |
| An installed CLI or app changing version                                   | condition `versionChanged`                      |
| A time (a canary window, "tomorrow morning")                               | `schedule_wake` with `inMinutes` or `at`        |

- With `onPr` or a `condition`, the time is only the fallback. Never wait for another pull request on
  a timed wake alone: nothing would notice when the wait stops making sense.
- Write the `note` as what to do then, not "check": "Canary at 45 minutes: compare its error rate with
  the baseline; roll back if it doubled."
- For example, to wait for a dependency's release to age three days on npm:
  `condition: {kind: "releasePublished", source: "npm", name: "<package>", after: "<current version>", minAgeDays: 3}`.
  The result's `when` spells out what was armed, with its defaults.
- An orchestrator can brief a worker to set its own wake rather than sleep. A parked thread or a
  paused workspace holds a wake, closing the thread drops it, and an archived worker isn't woken.

## Recover and hand off

- **A worker looks stuck or idle**: read its row with `detail: true`, or the thread with `get_thread`.
  Then `send_message` what changes its work. Steer is the default; `mode: "queue"` is for what changes
  nothing it does now; `mode: "interrupt"` is for an urgent stop only. `stop_thread` stops its turn.
- **`main` moved, or a convention changed**: `broadcast_message` once, not a send to each worker.
- **Its worktree is missing**: `restore_worktree` recreates it from the branch. What was uncommitted is
  gone. If the branch is gone everywhere, `fromPr: true` recreates it from its pull request's head.
  `afresh: true` starts it from the default branch without the earlier work, once the user approves.
  The thread is cold afterwards: message it to carry on.
- **Its setup changed** (settings, MCP servers, CLAUDE.md or AGENTS.md, skills): `restart_session`.
- **The wrong model**: `set_thread_model` (no card on your own worker; another model of the same
  agent).
- **Handing work on**: the old worker commits and pushes its branch and reports where it stopped
  (`nextStep`). Spawn the new one with `base` set to that branch and its own `branch`, briefed with
  what the report says is left.
- **Archive** a worker whose work merged or was delivered once it waits on nothing. Keep one with a
  wake pending or a next pull request to open. Archiving one with an open or monitored pull request is
  refused unless `force`.
- **As a worker**: a limit on one step (a refusal, a step only a person takes) is said plainly and
  the rest finished first; `report` `blocked`, with what you tried and ruled out, only when nothing
  else can move. To
  settle a conflict with a sibling, `send_message` it by its full `threadId`. After a restart, the
  continuation names the outward steps Gram saw the cut-off turn start; repeat nothing it says went
  through, and for the rest, and anything done by other means, check your worktree, git history and
  GitHub before you repeat a push, a pull request or a comment.
