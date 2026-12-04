# The workspace shared folder: how it works, what is weak, and what to change

Status: research and a recommendation, 29 November 2026, now being built. Step 1, the "do now"
set, has shipped; step 2 has its first half (the log and the store, below). The
[shared folder section](../AGENTS_AND_FEATURES.md#workspace-shared-folder) describes what ships
today; the measurements and "how it works today" below are from before step 1.

Decided on 29 November 2026:

- The mirror is replaced by the store with versions and a view per machine: all six steps under
  [getting there](#getting-there-from-todays-folder), in order.
- The whole "do now" set is built first, items 1 to 8.
- On a conflict the later write wins, and what it replaced is kept for fourteen days. So is a
  deleted file.
- Screenshots and recordings go with the thread, and a folder's images stop syncing past a cap.
- A new machine receives a scoped copy and fetches the rest on demand.
- A feature's folder is archived seven days after the feature is done and deleted thirty days
  after that.

The shared folder is one folder per workspace that every thread in it reads and writes, on the
control plane's machine and on every other machine a thread runs on. This note reads the code,
measures one busy workspace's real folder, says what is wrong, and ranks what to change: a "do
now" set, a "next" set, and the design to move to.

## The short version

- **It can lose everything.** A machine that comes back under the same id with an empty mirror
  makes the sync delete the whole folder, on the control plane and then on every machine. A test
  against the real sync code reproduces it. This is the first thing to fix.
- **A new machine copies everything, slowly, and is deaf while it does.** The measured folder
  (3,523 files, 375 MiB) took 17 to 30 minutes to reach a new machine. Until that round ends, the
  machine's own new files don't leave it and newer files from elsewhere don't reach it. Both of
  the late files that prompted this note are explained by that.
- **Almost nothing in it is read again.** 98% of the bytes had not been written or named in any
  tool call for over a day. 97% of the bytes are screenshot frames from three investigations on
  one day, each read by at most one thread other than its writer. Every new machine still copies
  them.
- **It stops silently at its limits.** The folder sat at the 5,000-file limit for at least two
  days. Files past the limit were not carried, and nobody was told.
- **Agents are told too little.** A session is told the path and that changes arrive "in
  seconds". It is not told what is there, how big it is, or whether its copy is complete. About
  a third of threads ever touch the folder.

The recommendation: fix the data loss and the blocked rounds now, give each feature its own
folder with a lifetime next, and move from "mirror everything everywhere" to a store with
versions that each machine sees a part of.

## How it works today

### Where it is and how a thread gets it

- The control plane keeps each workspace's folder with its own data, at
  `<data>/shared/<workspace>/`. This is the canonical copy. What each machine's mirror last agreed
  on is kept beside it, in `<data>/shared-sync/<machine>/<workspace>.json`: one hash per path
  ([shared folders](../../packages/server/src/shared/shared-folders.ts)).
- A thread on the control plane's own machine is given that folder directly. A thread on another
  machine is given a mirror on that machine: `shared/<workspace>/` under the host's own folder, or
  under `GRAM_HOST_SHARED` ([host config](../../packages/server/src/host/host-config.ts)).
- A session gets the folder as one more directory it may read and write, and a three-line note at
  the end of its instructions: the path, that changes reach other machines in seconds, that the
  later write wins, not to put credentials there, and to write paths for other threads as
  `<shared>/…` ([note](../../packages/server/src/shared/note.ts),
  [session lifecycle](../../packages/server/src/runtime/session-lifecycle.ts)).
- There is no tool for it, no environment variable, and no view of it in the app. Solo threads
  and memory updates get no folder. Every other role gets the same folder with the same rights,
  reviewers included.

### The sync

- **Shape.** Hub and spoke. Each machine's mirror syncs only with the control plane, over the
  connection its host already holds. A file written on machine A reaches machine B in two hops: A
  to the control plane, then the control plane to B.
- **Trigger.** A timer. For each connected machine and workspace, a loop sleeps 5 seconds and runs
  one round. Nothing watches the file system. The loop ends after 60 rounds in which the machine
  was away.
- **A round** ([sync](../../packages/server/src/shared/sync.ts)): both sides list every file
  (path, size, time, SHA-256), the lists are compared with what the two last agreed on, and the
  steps run one at a time: deletes first, then copies, smallest file first. A file goes as base64
  in parts of up to 4 MiB, arrives under `.gram-incoming`, is checked against its hash and moved
  into place. Every write and delete names the version it replaces, so a file that changed since
  it was listed waits for the next round.
- **Conflict rule.** Three-way, by hash. Changed on one side: that side wins. Changed on both: the
  later modification time wins, compared across the two machines' clocks. An edit beats a delete.
  The loser's bytes are gone; nothing is kept and nobody is told.
- **Deletes carry.** A file that was agreed and is now absent on one side is deleted on the other.
- **Opening a session.** On a machine that has synced before, the open waits up to 30 seconds for
  a round. On a machine that has never held the folder it waits 3 seconds, then the first copy
  carries on in the loop. Either way the session then starts, whatever has arrived.
- **Stopping a machine.** When a machine is readied to stop, one more round is asked for and given
  15 seconds ([stop and resume](../../packages/server/src/host/stop-resume.ts)).
- **When the control plane is away** (the app is closed, the computer sleeps): nothing moves.
  There is no path between two machines. Each mirror keeps what it has, and catches up when the
  control plane is back.

### Limits

| Limit                | Value  | What happens past it                                             |
| -------------------- | ------ | ---------------------------------------------------------------- |
| One file             | 64 MiB | Stays where it was written. Never carried.                       |
| Files in a workspace | 5,000  | The listing stops, in name order. Later names are never carried. |
| One machine's copy   | 2 GiB  | That machine is sent nothing more until a delete makes room.     |
| Path                 | 1,024  | Refused, with `.git`, `HEAD`, links and `.gram-*` names.         |

None of these tells anyone. A round logs its counts at debug level only; the only shared-folder
line in a normal log is "a round failed" when a machine isn't answering.

### On a hosted server

The control plane is the server, so the canonical copy is a plain folder on the server's data
disk. Gram's own object store is not used for it: a deployment that keeps or copies the data
folder keeps the shared folders ([embedding](../EMBEDDING.md#shared-folders)). Every thread runs on
a provider machine, so every thread reads a mirror.

### What already tidies

Only one corner. Pages copied from another machine for a mock card land in `attachments/` inside
the shared folder, and that folder keeps only its newest copies
([places](../../packages/server/src/preview/places.ts)). Nothing else is ever removed, on any
side: not files, not the per-machine agreement records, not a machine's mirror after its threads
end.

## What one real folder looks like

Measured on 29 November 2026 on a desktop control plane, in a workspace that had run 363 threads
since the folder shipped on 15 November, 241 of them on provider machines. Read-only: sizes,
times, hashes and names. Contents were scanned for credential-shaped strings but not read.

**Size.** 3,523 files, 375 MiB, 72 top-level entries, 48 of them loose files at the root. That is
70% of the file limit and 18% of the byte limit.

| What                                        | Files | MiB   |
| ------------------------------------------- | ----- | ----- |
| Images (`.jpg`, `.png`, `.gif`)             | 3,077 | 368.1 |
| Markdown                                    | 374   | 5.2   |
| Everything else (text, JSON, scripts, logs) | 72    | 1.7   |

Three folders written on one day hold 3,005 files and 362 MiB: screenshot frames from three UI
investigations. That is 85% of the files and 97% of the bytes. The largest file is 4.9 MiB;
3,032 files are between 64 KiB and 1 MiB. 53 files (3.7 MiB) are byte-for-byte copies of another.

**Age.** By last write: 311 files under a day, 29 at one to three days, 3,169 at three to seven
days, 14 at seven to fourteen days, none older. Nothing is older because the folder had reached
693 MB eight days after shipping and was cleared by hand on 23 November: 668 MB of week-old
screenshots and review evidence were moved to a folder outside the sync, with the user's
approval, and a memory note was written to keep bulky evidence out. The next day 3,143 files and
366 MiB were written.

**What is read again.** The file system's access times say nothing here (every file's access time
is the day it was written), so this uses the transcripts: every tool call that names a path in
the folder.

- 117 of the 363 threads named the folder's path in any tool call (72 of the 241 on provider
  machines). Two thirds of threads never touched it.
- Of the 72 top-level entries, 39 were last named within an hour of their last write, 16 within a
  day, 2 within three days, 1 later, and 14 never.
- 66 entries, 3,207 files and 366.8 MiB (98% of the bytes) had been neither written nor named in a
  tool call for over a day. For three days: 52 entries and 365.5 MiB.
- The three large folders were named by one, two and one threads.

**Machines.** 95 machines have a recorded agreement for this workspace (38.7 MiB of records). The
logs show 97 machines seen for the first time in eight days: nearly every worker gets a new
machine, so nearly every worker makes a first copy.

- When each machine was last heard from, 73 held every file written by then. 22 did not, and three
  recent ones had stopped at 54%, 72% and 86% of the files.
- 40 machines' records from 21 to 23 November hold exactly 5,000 or 5,001 paths. The folder was
  at the file limit for at least two days. Files past the cut were not carried. Nothing recorded
  it and nobody noticed.

**How long a first copy takes.** Two new machines were followed through the logs and their
agreement records while they copied. One came online at 23:16:52 and had 222.9 MiB (2,544 files)
ten minutes and twenty seconds later; the other had 152.8 MiB (1,952 files) after eight minutes
and twenty seconds, and 265.3 MiB after seventeen and a half minutes. That is 0.21 to 0.36 MiB a
second and two to four files a second, so 17 to 30 minutes for the whole folder. Both connections
closed three times in twenty minutes at the same instants; each close ended the round early, and
the next round carried on from what had arrived.

**What it costs when nothing changes.** One listing of this folder is about 0.6 MiB of JSON. Each
connected machine sends one every 5 seconds: about 0.4 GiB an hour per machine, before any
compression, to learn that nothing changed. Twelve machines were connected during the
measurement.

**What looks sensitive.** No file has a credential-shaped string (private key blocks, provider and
forge tokens, cloud access keys, signed tokens). No `.env` or key file by name. Six text files
hold email addresses. The 3,077 images are screenshots, which can show anything that was on
screen; they were not inspected. Four shell scripts and a patch file are there for other threads
to run or apply.

## What is wrong

### Correctness

1. **An empty mirror under a known id empties the folder.** The agreement record is kept on the
   control plane, by machine id. A machine's id is its key, which can outlive its disk: a
   provider can resume a machine without its disk, and a work volume can be wiped or swapped. The
   machine then lists nothing, the record says every file was agreed, and the round reads that as
   "deleted there": it deletes every file on the control plane, and the next rounds delete them
   from every other machine. Nothing keeps a copy. A test against `makeSharedFolders` reproduces
   it: two files, one sync, remove the mirror's folder, and the control plane's folder is empty
   within the next round. Gram already knows when a machine is back on another disk; the shared
   folder doesn't ask. Not seen in production; nobody would have been told if it had happened.
2. **A round is one long, blind step.** Both sides are listed once, then the copies run one after
   another until they are done. During a first copy that is 17 to 30 minutes for this folder. A
   file the machine's own thread writes in that time is in no list, so it does not leave the
   machine until the round ends. A file written elsewhere in that time does not arrive either.
   And because copies go smallest first across the whole folder, a 200 KiB file waits behind some
   3,000 smaller ones. This explains both late files that prompted this note: a judges' folder
   written on a machine that was still on its first copy, and a file that another machine needed
   while it was still on its own.
3. **The last sync before a stop can't do its job.** The round asked for at a stop queues behind
   the round already running and is given 15 seconds. It cannot fail the stop. A machine stopped
   during a first copy keeps its unsent files on its own disk only; if that disk is later
   reclaimed, they are gone. Not seen; read from the code.
4. **No signal that a copy is behind.** The session starts after 3 or 30 seconds whatever has
   arrived, and its note says changes arrive in seconds. 22 of 95 machines were short when last
   heard from.
5. **The limits are silent cliffs.** Past 5,000 files the listing stops in name order, so which
   files stop syncing depends on their names, in both directions, with no notice. This folder hit
   it. One day's screenshots (3,143 files) would hit it again from an empty folder in two days.
6. **The later write wins by two machines' clocks, and the loser is gone.** No copy is kept and
   nobody is told. The same goes for a delete: any thread's `rm -r` in its mirror removes the
   files for everyone within seconds, with no way back.

### Performance

1. **Every new machine downloads everything.** 95 machines, a 375 MiB folder, a third of threads
   using it, 2% of bytes read after a day.
2. **Steady cost grows with files times machines.** A whole listing from every machine every 5
   seconds, compared in full.
3. **Receiving a file walks the whole mirror twice** to count its bytes against the 2 GiB limit
   ([tree](../../packages/server/src/shared/tree.ts)), so a first copy of n files makes about n²
   `lstat` calls: twelve million for this folder.
4. **Hashes are remembered only in memory.** After a restart of the app or of a host, the first
   listing reads every byte again.
5. **One file at a time, as base64 inside RPC messages.** Two to four files a second.
6. **Agreement records are never removed** and each is rewritten whole on every change.

### Lifecycle

1. **Nothing expires and nothing is owned.** The folder does not record who wrote a file or which
   feature it belonged to. 48 loose files sit at the root.
2. **A note asking agents to keep it small did not hold for a day.**
3. **Stale files mislead.** Names like `…-handoff.md`, `…-handoff-2.md`, `…-handoff-3.md`,
   `…-round-4-request.md` and `…-review-blockers.md` sit beside each other with nothing saying
   which is current or whether the work they describe has merged.
4. **There is no index.** To learn what is there, an agent lists a folder of 3,500 files.
5. **Tidying is manual and leaves its own litter**: the hand-made archive (693 MB) is in the data
   folder, referenced by nothing.

### Security

1. **Everything goes to every thread and every machine**, including reviewers and judges running
   on another provider's model, and stays on each machine's disk after its threads end.
2. **The sync has no credential guard.** The copy that brings a mock from another machine refuses
   dotfiles and credential paths; the sync carries any name. "Don't put credentials there" is the
   only protection, and screenshots are the likeliest leak.
3. **Any thread can change or delete any other thread's files.** A reviewer can rewrite what it
   reviews; a judge can edit the packet or another judge's verdict.
4. **No provenance.** A handoff or brief in the folder is read by the next agent as trusted
   instructions, but it may have been written by a thread that handled untrusted input.
5. On a hosted server with several people in a workspace, one person's worker output lands on
   every other person's machine.

### How agents use it

1. They are told the path, "in seconds", "later write wins" and "no credentials". They are not
   told what is there, how big it is, whether their copy is complete, or where to put things.
2. Briefs gave the control plane's own path to workers on other machines until the `<shared>`
   convention was added on 28 November.
3. Workers on provider machines were for a while believed unable to see the folder, and briefs
   pasted content instead. The belief was wrong, but the folder gave nobody a way to check.
4. A worker reports "done, the files are in the shared folder" before they have left its machine.
   The reader looks, finds nothing, and trusts the folder less.
5. An agent cannot tell "not written yet" from "not arrived yet", and has nothing to wait on.

## What the folder is used for

Three different jobs share one mechanism, and it fits none of them well.

| Job                           | Example                                         | What it needs                                                        |
| ----------------------------- | ----------------------------------------------- | -------------------------------------------------------------------- |
| A handoff between two threads | A packet for judges, a review's findings        | To be there when the reader starts, or when the writer says done     |
| Evidence for the person       | Before and after screenshots, recordings, mocks | To reach the control plane and the thread's card; no other machine   |
| Something the workspace keeps | Research notes, audits, design reviews          | A curator, and usually a better home: a doc, a memory note, the repo |

A mirror of everything to everyone gives the first job no delivery guarantee, sends the second
job's bulk to machines that will never open it, and gives the third job no curator.

## What to change

Each item says what it changes, what it costs, what it risks, and what it would have done for the
two late files.

### Do now: small and safe

| #   | Change                                                                                                                                                                                                                                                                                                                                                                                   | Cost        | Risk                                                                                                 | For the two late files                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | **Never take an empty or unknown mirror as deletes.** Give each mirror an identity file (`.gram-mirror`, a random id) and keep the id in the agreement record. A mirror whose id is missing or different is a new mirror: its record is dropped and it is sent the folder again. As a second guard, a round that would delete most of the control plane's files holds and warns instead. | 1 day       | Low. A mirror removed by hand comes back instead of deleting everywhere, which is the safer reading. | Nothing; it prevents losing the folder.                                                                              |
| 2   | **Short rounds, uploads first.** A round does what the machine wrote first, then what it is owed, newest first within a size class, and stops after about 20 seconds or 200 files to list again. A first copy becomes many rounds.                                                                                                                                                       | 1 to 2 days | Low. Rounds already end early when a connection drops, and the record already handles that.          | Both fixed: the judges' folder leaves within one round, and a recent file reaches a new machine in its first rounds. |
| 3   | **Tell the session the state of its copy, and stop saying "in seconds" without it.** The note says how many files and bytes the folder holds and, on a new machine, that the copy is still arriving and old and large files come last. A `shared_status` tool answers "your copy holds N of M files; K of yours have not left this machine", and `shared_wait` waits for a named path.   | 2 days      | Low. A new tool is two more descriptions in every session.                                           | The reader could have waited for the file by name instead of finding nothing.                                        |
| 4   | **A report waits for its files.** When a thread on another machine reports done, the control plane first runs a round for that machine, and the report says so if anything of the thread's has not arrived.                                                                                                                                                                              | Half a day  | Low. Up to 30 seconds added to a report, only when files are waiting.                                | The first late file: the report would have waited or said so.                                                        |
| 5   | **Say when a limit is near or hit.** A notice to the orchestrator and in the app at 80% of the file or byte limit, and for any file held back. Log each round's duration and counts at info level.                                                                                                                                                                                       | Half a day  | None.                                                                                                | Nothing; it would have shown the two days at the file limit.                                                         |
| 6   | **Cheaper rounds.** Keep a running byte count instead of walking the mirror twice per file, keep hashes across restarts, and copy three or four files at once.                                                                                                                                                                                                                           | 1 day       | Low. Needs a measurement before and after on a real machine.                                         | Shorter first copies. How much is not known until measured.                                                          |
| 7   | **Hold credential-shaped names back from the sync**, with the check the mock copy already uses, and say so to the writer.                                                                                                                                                                                                                                                                | Half a day  | A false match holds a harmless file; the notice says how to rename it.                               | Nothing.                                                                                                             |
| 8   | **Remove what is orphaned.** Drop a machine's agreement record and its mirror when the machine is removed.                                                                                                                                                                                                                                                                               | Half a day  | None.                                                                                                | Nothing.                                                                                                             |
| 9   | **Tidy the measured folder by hand once more**, with the person's say: moving the three screenshot folders out takes it from 375 MiB to 13 MiB and a first copy from about 25 minutes to about one.                                                                                                                                                                                      | Minutes     | The files stay on the control plane's machine, outside the sync.                                     | Both, for now. It lasted a day last time, so it is no fix.                                                           |

### Next: a lifetime and a smaller first copy

1. **A folder per feature, which closes with the feature** (decided). A worker's note names
   `<shared>/<feature>/` as its place to write. Gram records which thread and feature wrote each
   path. When the feature's work is over (its pull requests merged, or its card closed), the
   folder becomes read-only; seven days later it moves to an archive on the control plane, outside
   the sync but still listed and restorable; thirty days after that it is deleted. `<shared>/keep/`
   is the one place that never expires, with a small size limit. A loose file outside both expires
   after fourteen days untouched. The orchestrator is shown what is about to be deleted.
   Cost: about a week. Risk: deleting something wanted, which is why archiving comes first, a pin
   holds a folder, and `keep/` is exempt. Seven and thirty days are the defaults chosen for the desktop; an embedder
   may make them a setting.
2. **A machine gets what its threads need, and a list of the rest** (decided). Sent at once: its threads'
   feature folders, `keep/`, any path the brief names, and whatever was written in the last day up
   to a size limit. Everything else is in an index file at the folder's root (path, size, age,
   writer, here or not) and is fetched by path or prefix with a `shared_get` tool. A brief can name
   what its worker needs, and the session's open waits for exactly that. Cost: one to two weeks.
   Risk: an agent searches the folder and misses a file that is listed but not fetched, so the
   index and the note must make "listed, not here" plain.
3. **Keep what an overwrite or a delete replaces** (decided), for fourteen days, on the control plane, by
   hash. The later write still wins in the folder, but the earlier one can be listed and restored,
   and both writers are told when a round resolves a conflict. This is "keep both" without
   conflict files in the folder, which agents ignore. A refusal is not possible while writes are
   plain file writes: the write has already happened by the time the sync sees it. Cost: three to
   five days.
4. **Read-only for reviewers and judges.** A reviewer's machine is sent the feature folder, and the
   sync carries back only what it writes under its own `reviews/<thread>/`; anything else it
   changed is put back. This is enforceable for a thread on its own machine and advisory for
   threads sharing the control plane's machine. Cost: three to four days.
5. **Evidence goes to the thread** (decided). Screenshots and recordings for the person are sent with the
   thread (`send_file`, `show_mock`) and live as long as the thread does. A feature folder past a
   size limit (say 20 MiB or 300 files) stops syncing its new images and tells the writer where
   they belong. Cost: a few days. Risk: a worker that really does hand frames to another worker
   has to name them in the brief.
6. **A view for the person.** A Shared section in the Files tab: folders by feature, size, age,
   and archive, pin, restore and delete. Cost: about a week, with a mock first.

### The design to move to: a store with versions, and a view per machine

If this were built again it would not be a mirror.

- **The control plane keeps a store, not just a folder.** File bodies are kept by hash. A log
  records every change: path, hash, size, writer (thread and feature), time. Each change has a
  number, so the workspace's folder has a version, and "is my copy complete" has an exact answer:
  "you hold version 812 of 814".
- **A machine holds a view.** The log reaches every machine at once, as changes rather than as a
  whole listing every 5 seconds. Bodies arrive for what the machine's threads need and on demand
  for the rest. The folder on disk stays a plain folder, because agents work best with plain
  files and their own tools.
- **Changes are pushed.** A watcher on each side sends a change when it happens, with a full
  comparison every few minutes as the safety net. Idle cost falls to nothing and "in seconds"
  becomes true.
- **Nothing is lost.** An overwrite or delete adds a log entry and leaves the earlier body until
  it ages out. A wrong delete, a lost conflict or a bug like the first one above is a restore.
- **Lifetime is part of the store.** Each path belongs to a feature or to `keep/`; closing a
  feature closes its paths.
- **Where a server has an object store, bodies can go straight between it and a machine**, with
  the control plane handing out short-lived links, instead of as base64 over the host's
  connection.

Why not the alternatives:

| Alternative                               | For                                                                           | Against                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep the mirror, hardened ("do now" only) | Least work                                                                    | Still copies everything to everyone and still has no lifetime; the folder was back to 366 MiB a day after it was cleared.                                                                                                                                                                                                                |
| A git repository per workspace            | Versions, content addressing, partial clone and conflict refusal for free     | Machines reach the control plane only through the host's own connection, so it needs a custom transport; someone must commit for the agent; image frames bloat history; and a repository arriving from another machine brings hooks and config, which the folder refuses today on purpose. The store above is git's model without those. |
| An object store only                      | Durable and fast where there is one                                           | A desktop has none. It is a place for bodies, not a design.                                                                                                                                                                                                                                                                              |
| No folder: published docs and attachments | Docs have an owner, a reader and revisions; attachments die with their thread | Agents lose plain files for a multi-file handoff (a packet of twelve files, a folder of verdicts, a script). Worth doing for the evidence and the keeping jobs, not for the handoff job.                                                                                                                                                 |

So the folder stays, but narrower: a working folder per feature that ends with the feature, a
small kept shelf, evidence with the thread, and conclusions in a doc, a memory note or the repo.

### Getting there from today's folder

Each step ships on its own and leaves a working folder.

1. The "do now" set. The mirror is safe and no longer blind.
2. The log and kept versions on the control plane (next 3), recording the writer. The folder on
   disk is unchanged; the store sits beside it. Built in two parts:
   - **2A, the log and the store (built).** Bodies by hash under
     `<data>/shared-store/<workspace>/objects/<sha256>`, and a `shared_log` table in the database:
     workspace, sequence number, path, hash (none for a delete), size, time, the machine, the
     thread when it was the workspace's only unfinished one on that machine, a conflict mark, a
     refused-delete mark and whether the body is kept. The race between "keep the earlier body"
     and "never delay the file" is removed rather than bounded: a file a round overwrites on the
     control plane gets a second name in the store's `staged/` by a hard link made under the
     folder lock just before the atomic rename (same disk, no copy, no wait, and the path is never
     absent, so a crash or another machine's listing loses nothing), a
     file it deletes goes to the folder's trash as before, and one worker per workspace hashes,
     deduplicates, counts against `SHARED_STORE_MAX_BYTES` (4 GiB) and logs them afterwards, from
     a queue of at most `SHARED_STORE_QUEUE` changes and `SHARED_STAGING_MAX_BYTES` set aside.
     A machine's losing version in a conflict is read into staging by the round before it is
     overwritten there (the mirror doesn't keep what a write replaces, and its trash isn't
     readable over the host protocol). The worker also lists the folder every five seconds for
     local threads' changes, and copies current versions (clone, or a bounded copy through the
     opened file) so a later local overwrite doesn't lose them; a version that lived less than one
     listing interval can be missed. A version logged without its body is marked as such, with a
     warning, and a notice unless only a listing raced a local writer. The worker stops when the
     workspace is removed (the log also refuses rows for a removed workspace) and with the
     server. Each machine has a position in the log, so `shared_status` answers "version N of M".
   - **2B, sweeping and restoring.** Dropping what was replaced or deleted more than 14 days ago,
     and, when a body doesn't fit, the earlier versions replaced longest ago down to 75% of the
     ceiling, never a path's latest (built: one busy workspace filled its 4 GiB in under two days
     with versions of one append-only file). Tools to list a path's history and restore a version
     are next.
3. Feature folders and their lifetime (next 1), with the view for the person (next 6). Existing
   top-level entries are matched to features by name and shown to the person once; what matches
   nothing goes under `unsorted/` with the fourteen-day rule.
4. Machine views (next 2 and 4). A mirror becomes a part of the folder plus the index.
5. Pushed changes in place of the 5-second listing.
6. Direct transfer through an object store, where a server has one.

Steps 4 to 6 are taken further in [a lazy shared folder](shared-folder-lazy.md): where the
bytes live, what an agent sees of a file not yet fetched, and the phases to build it.

All six are to be built, in this order. Steps 1 to 3 stand on their own, so each can be measured
before the next starts: the copy rate and the idle traffic after step 1, and what is still read
from the archive after step 3.

## Where things belong instead

| What is in the folder today                     | Better home                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| Screenshots, frames and recordings for a person | The thread, as sent files or a mock card                                 |
| A design and its review rounds                  | A design note in the repo, or a published doc bound to the pull request  |
| A handoff to the next worker                    | The next worker's brief, with files in the feature folder                |
| Research with a lasting conclusion              | A memory note for the conclusion, a published doc for the long form      |
| Audit and scan findings                         | Issues, or a doc; the folder only while they are being triaged           |
| Mocks                                           | `docs/design/mocks` in the repo, as the mock-first playbook already says |
| Scripts another thread should run               | The repo, where they are reviewed                                        |

## What was and wasn't checked

- Read: the shared-folder code, its tests, the host protocol, session open, stop and resume, the
  mock copy, and the docs named above.
- Run: one scratch test for the empty mirror, against the real sync code. It fails on the commit
  this note was written from.
- Measured: one workspace's folder, its agreement records, eight days of logs and its
  transcripts, on one desktop control plane.
- Not checked: a hosted server's folder; whether the empty-mirror delete has happened anywhere;
  why the two machines' connections closed during their copies; how much of the copy rate is the
  network and how much the per-file cost; the contents of the images.
