# Moving a worker to another machine

[Up: other machines](../MACHINES.md#move-a-worker-to-another-machine) ·
[Several workers on one machine](../EMBEDDING.md#several-workers-on-one-machine)

Status: the first two slices are built (a move between any two machines, this computer
included, for a worker that isn't in a turn). The rest is in [the order below](#build-order).

A move takes one thread that runs on machine A and continues it on machine B: the same thread, the
same conversation, the same branch and pull request, with what it hadn't committed. It is not
[moving a thread to another Gram](move-a-thread.md), which bundles a thread for another server and
leaves the agent's session behind.

## What moves, and what doesn't

The thread never moves. Its record, the transcript, the queue, its plan, pull requests, merge
intents, monitors, wakes and questions are in this Gram's database, keyed by thread. Where its
folders are is one field of that record (`Thread.checkout`), and writing it is the switch.

| Piece                                                             | On a move                                                                                                                        |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Commits, pushed or not                                            | Moved: unpushed commits are ancestors of the kept commit.                                                                        |
| Uncommitted and untracked files                                   | Moved on the folder's hidden ref (`host.stop.keep`). Staged changes come back unstaged.                                          |
| Folders in other repositories (`extraCheckouts`)                  | Moved, all of them or none.                                                                                                      |
| The agent's own conversation                                      | Moved for Claude Code and Codex (`host.sessionCarry.*`). Otherwise a new session is given the recent turns, and the thread says. |
| Files git ignores (installs, build output, `.env`)                | Not moved. They were never kept, build output is no use on another architecture, and a secret in one stays where it is.          |
| Stashes, other branches, tags, git hooks and config               | Not moved: they are the clone's, shared by every thread there.                                                                   |
| Sign-ins, tokens and keys                                         | Never read and never moved. A session runs on the credentials of the machine it is on.                                           |
| Terminals, background tasks, previews                             | Don't move: processes can't. They end where they ran.                                                                            |
| "Always allow" answers, a held size, access a machine was granted | Not moved: asked again.                                                                                                          |
| Folders the user granted (`request_directory`)                    | A path on the old machine. The move is refused until they are taken away.                                                        |
| Checkpoints for undoing a turn                                    | Not moved: turns before the move can't be undone after it.                                                                       |

## The agent's conversation

Claude Code keeps a session as `<config>/projects/<folder path with - for every other character>/<session id>.jsonl`,
with a folder of the same name for subagents and large tool results. Codex keeps one as
`<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`. Each resumes a session by its
id from that file, and neither file is on the machine a thread moves to.

A host that names `session-carry` reads and places those files:

- `host.sessionCarry.list` and `.read` give one session's files, each with its size and digest.
- `host.sessionCarry.write` stages a file on the other host, and `.place` puts the staged files
  where the CLI looks for the thread's new folder, once every one has the size and digest named.
  All of them or none; a different session of that id already there is never replaced.
- `host.sessionCarry.drop` removes a session's files, where a thread left or a move was abandoned.

Both ends hold every name to `isCarriedFileOf`: a session's own transcript and what is under its
own folder, or its own rollout. No name reaches another session, a settings file or a sign-in. The
roots are the host's own, never a caller's, and a file is the session's only where no link stands
anywhere between the configured sessions folder and it, and it has one name: a project folder, a
session's folder or a file that is a link, or a second hard link to a file, is never read or
written through. The bytes are relayed by this Gram, which keeps no copy. They are never parsed:
both formats are their CLI's own. A session over 64 MB isn't carried.

A move that is abandoned takes back the files it placed and nothing else (`drop` with `only`): a
session of that id that was on the machine before, in that folder or another, stays.

**What the boundary is, and isn't.** It keeps credential stores and other sessions out of a move.
It says nothing of what a conversation holds: a transcript carries whatever its agent read or
printed in a turn, a secret among it, and so do the files in a folder that git doesn't ignore.
Both land on the machine the thread moves to, readable by the workers there.

What a carried conversation still loses: the model's earlier reasoning, when the new machine runs
on another account (the provider drops it without an error); the prompt cache, once; and paths in
its history, which name the old machine when the folder's path changed. A conversation the new
machine's agent doesn't find, though its files were placed, is recorded as not carried: the
thread goes on in a new session given the recent turns, and its files stay where they were.

## The sequence

`host/worker-move.ts`, around `ThreadRuntimes.relocate`:

1. **Check.** Refused with the reason, nothing changed: a thread in a turn or with work in the
   background (a shell, a subagent), one whose last move's hand-over the provider hasn't
   confirmed, in a folder Gram didn't make from a clone, working in another worktree than its own, or given
   folders that are only on its machine; a machine too old to take another's work.
2. **Claim.** No send, turn or session of the thread starts until the move lets go. Its place on
   the new machine is taken, by the same decision as a spawn's.
3. **Quiesce.** Its session is put to rest.
4. **Snapshot.** The machine it leaves keeps every folder on its hidden ref and pushes it, and
   gives the session's files.
5. **Build and verify.** The other machine makes each folder from that ref, held to the commit
   kept, and places the session's files, each held to its digest.
6. **Switch.** One write, under the thread's lock, only if nothing started and the thread is still
   where the move found it: its folders, its place, where it came from (`Thread.relocated`), and
   what the move still owes (below).
7. **Resume.** A session opens on the new machine. The agent's next input starts with Gram's note
   of the move, and the transcript marks it.
8. **Settle what is owed.** Two debts are written with the switch and paid after it, each again
   until it is paid, by the move itself or by a look every two minutes:
   - `relocated.sourceHeld`: the machine it left keeps its folders and its conversation's files
     until a session of the thread is **seen open** where it is now. A session that fails to
     start there, for want of a sign-in or a model, leaves everything where it was.
   - `relocated.handOver`: a provider that is told of moves hears where the worker came from and
     which branches go with it. A refusal is final and is said in the move's result, and so is an
     answer that moved none of them (`relocated.handedNone`) or a provider that keeps seats but
     isn't told of moves.

   A folder some thread uses on the machine it left (another one, or this one back again) is
   never removed: its debt is dropped. A thread moved on before a session opened where it went
   carries what earlier moves owe (`relocated.earlierHeld`, at most four) and pays it all once a
   session opens; moved back to a machine that still holds an older copy, the move clears that
   copy first, as its folder would hold the branch and its conversation would refuse the newer
   one. A conversation is never dropped on a machine the thread is on.

Until the switch the machine it leaves is untouched but for a hidden ref, and everything made on
the other is removed again, so a move abandoned at any step leaves the worker working where it
was. Whether a move was switched is read from the thread's record, never from a flag in memory. A
thread has one checkout and a session opens only where it points, so nothing of it runs in two
places.

A server that stops between the build and the switch leaves a folder, staged files and a seat on
the machine the thread didn't move to: nothing of the thread's rights or record moved, and the
move can be asked again. Nothing sweeps those leftovers yet.

**A machine that is stopped** with its disk kept, by this Gram or by whoever runs it, is not gone:
a live move asks for it (`StopMarks.wanting`, as a session about to open does) and waits up to
`WAKE_WAIT_MS` for its connection.

**A machine that is gone** (`source: "gone"`, `move_worker`'s `lost`) is Gram's to establish, never
the caller's: it is taken only when the machine has no connection now and has had none for
`GONE_AFTER_MS` (the three minutes its host keeps a session without one, and a minute for the
host's last dial and check), counted from this Gram's start at the earliest, after which nothing
of the thread runs there. Against a connected machine, one that just dropped, or one that is only
stopped, it is refused and changes nothing; a stopped machine a move asked for that didn't come
may then be taken as lost.
Then nothing is asked of the machine. Each folder comes back as its last keep left it at the
remote, a turn it was in ends, and the agent starts a new session given the recent turns, told
when its work was last saved. What its disk still holds is never removed by the move. The same key
asked again does nothing twice, and the move returns once the switch is written: carrying a cut
turn on is the caller's own step.

## Who may move a worker

- An orchestrator, its own workers (`move_worker`). A worker has no such tool.
- Its place on the new machine is decided as a spawn's is (`worker-placement.ts`), so a move
  never puts a worker where a spawn of it would have been refused.
- A worker placed on an exclusive machine moves only to another exclusive machine of its own; the
  move itself refuses anything else, whoever calls it.
- Everything that can refuse a move without the machine it goes to (whose worker it is, whether
  it may be sent to now, its packing, whether this Gram has another machine, the worker's own
  folders) is asked before a machine is started or woken for it, so a move that can't happen never
  starts one. A machine started for a move that then fails is given back, and the log says so,
  with the machine and why.
- Between two machines a provider started that are kept apart from other machines the same way
  (`isolation`), an orchestrator's move needs no card. Any other move asks the user, with where it
  goes and that the workers on a machine can read each other's files: to or from a machine a
  person joined, to a machine of another isolation, and to a machine that isn't there yet.
- The branches a provider is told go with a worker are the ones Gram gave its folders when it made
  them, not what a folder has checked out when it moves.
- A provider that keeps something per machine for a worker, such as the right to push its
  branches, says `sharing.moves` and is told where the worker came from once the thread is
  switched ([what the provider keeps](../EMBEDDING.md#several-workers-on-one-machine)).

## Build order

1. A move between two other machines for a worker that isn't in a turn, with its conversation,
   and from a machine that is gone. Built.
2. This computer as the machine it leaves or moves to. Built: `host/move-end.ts` makes this
   computer a move's end in the server, with the same keep, restore and conversation calls a
   host serves, over its own git and CLI homes. A folder made here goes in the clone a project
   here is of that repository (`Project.originIdentity`, the thread's own project first), never a
   clone made for the move, as a plain folder directly under its `.worktrees`, on the branch Gram
   recorded (one the other machine says differs refuses the move), never taking a branch checked
   out in a folder here. It arrives untrusted until the user trusts it; the move records the
   folders it made here (`relocated.arrived`), and only those are trusted by the user's
   `thread.trustFolder` (never a fork's pull request head, one already untrusted where it came
   from or one the thread is put in later; going up again, a folder that came untrusted leaves
   without that mark) (a
   the computer's own user's call, never a member's, a window's or an agent's; `arrivedUntrusted`). A folder here is removed only while it is exactly
   as kept (`relocated.sourceHeld[].commit`, `MoveEnd.keptAsIs`: same tree, HEAD at or below,
   not locked, no link at its path, no other repository, an ignored folder's included); the
   conversation's files in the person's own CLI home stay, recorded (`relocated.leftHere`) so a
   move back sets exactly that file aside, renamed, for the newer one. A move back down never
   removes a folder an earlier move holds here: one still as kept lets go of its branch (its HEAD
   detached) and stays owed until a session is open here. A folder made here is marked untrusted
   in itself (`markUntrustedWorktree`), so every opener reads it. A folder here records no
   repository, so its project's origin says which it is. A provider that says
   `sharing.movesUp` is told the one branch of a worker moved up, at the commit this computer's
   remote-tracking branch was at (`relocated.handOver` with `up`), and gives it to the new
   machine on the signed-in person's word. A worker that follows a pull request is refused a move
   to a hosted machine that won't be handed its branch, before anything is started
   (`move_worker`'s `pushStaysOf`), unless `withoutPush: true`; then the card and the worker's
   note say it can't push that branch from there.
3. The conversation's files saved off the machine as its work is, so a machine that is gone gives
   back the real conversation.
4. Waiting for a turn to end, and moving now: the turn stops at its next tool boundary and carries
   on where the thread lands.
5. "Move to…" on a thread, the plan the user reads first, and the board's state, mock first.
