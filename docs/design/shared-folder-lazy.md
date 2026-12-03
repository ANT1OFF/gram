# A lazy shared folder

Status: phases 0 to 2 are built, phase 2 behind the `shared-lazy` host feature, which is off by
default (3 December 2026; see [phase 2 as built](#phase-2-as-built)). The rest is a design. It follows
[the shared folder rethink](shared-folder-rethink.md), whose decisions it keeps: fourteen days
of earlier versions, feature folders that close with their feature, evidence with the thread.
That note's "store with versions and a view per machine" is the shape; this note settles where
the bytes live, what an agent sees, and what to build in which order.

## The problem in numbers

- One busy workspace today: 660 files and 25 MiB live, but the store of earlier versions filled
  its 4 GiB in under two days. The cause was three append-only sample files, each rewritten every
  few seconds (about 7,000 versions). Nothing pruned the store; phase 0 fixes that.
- Earlier, the same workspace had 3,523 files and 375 MiB. 97% of the bytes were screenshot
  frames that at most one other thread ever opened. Every new machine copied all of it, at 0.2 to
  0.36 MiB/s, which took 17 to 30 minutes.
- Nearly every worker gets a new machine, so nearly every worker pays the first copy.

The bytes an agent reads are a small part of the bytes it is sent. Size only costs every machine
a download because every machine gets everything.

## 1. Where the bytes live

Bodies live in a **body store** keyed by SHA-256, one namespace per workspace. A **log** in the
control plane's database records every change: path, hash, size, writer, time and a sequence
number. Phase 0 already has both: `<data>/shared-store/<workspace>/objects/` and the
`shared_log` table. The log is the folder. A listing is the log's latest entry per path.

The body store is an interface with two implementations:

|                       | Local disk (default)                                                   | Deployment's object store                                                                                                          |
| --------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Where                 | `<data>/shared-store/<workspace>/objects/` on the control plane's disk | The deployment's HTTP object store, under `shared/<workspace>/objects/<sha256>`                                                    |
| Who uses it           | The desktop, and any server that wants nothing more                    | A hosted deployment that sets `GRAM_OBJECT_STORE_URL` and opts the shared folder in                                                |
| Transfer to a machine | Through the control plane, over the host's connection                  | Through the control plane, which reads the store; or straight from the store by a short-lived link, where the deployment allows it |
| Durability            | The disk's own                                                         | The store's own                                                                                                                    |

The contract stays the one in [embedding](../EMBEDDING.md#an-object-store): PUT, GET, list and
delete by prefix, bearer token. It gains one optional call, `POST <url>/links {key, method,
sha256}`, which answers a single-key URL that is valid for minutes. A deployment that doesn't
implement it gets transfer through the control plane, as the local disk does. Gram never names a
cloud provider. A deployment backs the contract with whatever it has.

**For a desktop-only user with no cloud:** the local disk, with nothing to configure. The control
plane's own folder stays a plain, full directory, as it is today. Current versions are clones of
the bodies where the file system has copy-on-write (APFS, Btrfs), so keeping them twice costs
nothing.

**For a hosted deployment**, the choice is between an object store and a disk on the control
plane's host:

|                           | Object store (S3 or compatible)                                                                | A disk on the control plane's host                                       |
| ------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Cost at rest              | About $0.023 per GB-month, for what is stored                                                  | About $0.08 per GB-month (gp3), for the size provisioned, plus snapshots |
| Request cost              | About $0.0004 per 1,000 reads and $0.005 per 1,000 writes                                      | None                                                                     |
| Capacity                  | No planning                                                                                    | Sized ahead and resized by hand                                          |
| Durability                | Across zones                                                                                   | One zone, unless snapshots are taken and restored                        |
| Transfer                  | Through the control plane; machines may download directly by link, so it is not the bottleneck | Everything passes through the control plane's connection to each host    |
| Scaling the control plane | Any replica can serve a link                                                                   | The volume attaches to one node, which pins the control plane to it      |
| What it needs             | A bucket or prefix and a token for the control plane only; worker egress to it only for links  | A volume and a mount                                                     |

Prices are AWS list prices for us-east-1 as of this note. Check them before deciding.

What one hosted deployment has today, read from its configuration: the control plane's data
folder is a 5 GiB block volume that one pod mounts. It already has an object store behind
Gram's contract, scoped to the workspace, that Gram uses for attachments and docs. Its worker
machines are unprivileged pods that can reach only their control plane, not the object store or
the internet.

**Recommendation:** the object store, through the existing contract, with bodies passing through
the control plane at first. A 5 GiB volume can't hold the 4 GiB of versions one workspace
produced in two days, and growing a volume per workspace is the capacity planning an object store
avoids. Because laziness cuts what each machine downloads to what it reads, transfer through the
control plane is enough to start. Direct links are a later step, only if measurements call for
them, since they need worker machines to reach the store. A disk stays the fallback for a
deployment without a store: it is the local-disk implementation with nothing new. Direct links
are [question 1](#questions-for-you).

## 2. Lazy distribution: what an agent sees

What can be built has hard limits. Agents use plain file tools and shells, on macOS and Linux,
in containers without privileges. FUSE needs `/dev/fuse` and `CAP_SYS_ADMIN` in a container, and
a system extension on macOS. A network mount (NFS, SMB) needs mount rights. An `LD_PRELOAD` shim
misses static binaries and doesn't work under macOS's system integrity protection. So a file
can't be fetched at the moment something opens it, and no design should depend on that.

What a machine holds instead is a **real directory**, filled by these rules:

1. **The listing at once.** When a session opens, the machine gets the log's latest entry for
   every path: about 150 bytes a file, compressed, and only the changes after that, pushed as they
   happen. Finding out what is there no longer costs a download.
2. **Small files at once.** Every file of 256 KiB or less is sent with the listing, up to 64 MiB
   in all, newest first. Text, notes, briefs, JSON and scripts are almost all under this
   threshold. In the measured folder, everything except images came to 7 MiB.
3. **Named files at once.** Every `<shared>/…` path in the thread's brief, or in a message it
   is about to receive, is fetched before the session starts or the message is delivered. A
   handoff arrives with its reader.
4. **The thread's own feature folder at once**, once feature folders exist (phase 5).
5. **Everything else on demand.** In place of a file that hasn't been fetched there is a small
   text file beside it, `<name>.gram-remote`:

   ```text
   frames/0412.png is in the shared folder but not on this machine.
   4.2 MiB, written 1 December 2026 14:02 by thread "UI pass" (version 812).
   Fetch it with shared_get {path: "<shared>/frames/0412.png"}.
   ```

**What a `cat` of a file that hasn't been fetched does:** `cat frames/0412.png` fails with "No
such file or directory". A real path never holds anything but the real bytes, so a script,
viewer or `grep` never mistakes a stand-in for content. `ls frames/` shows `0412.png.gram-remote`,
and `cat` of that says what to do. The session's note explains the convention in one line.

The tools, served by the control plane for the calling thread's workspace only:

| Tool                                                                 | What it does                                                                                                                                                                                           |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared_get {paths \| prefix, waitSeconds?}`                         | Fetches bodies into this machine's copy and answers when they are there. With `waitSeconds` it first waits for a path that doesn't exist yet, which makes `shared_wait` unnecessary.                   |
| `shared_ls {prefix?, sort: size \| age \| read, writer?, archived?}` | The log's view: path, size, writer, written, last fetched or read through a tool, whether it is here, and its version count. Grep and `ls` see only what is on the machine; this tool sees everything. |
| `shared_status`                                                      | As today: the version this copy holds ("812 of 814"), and what this machine wrote that hasn't left it.                                                                                                 |
| `shared_history {path}` and `shared_restore {path, version}`         | Earlier versions, for fourteen days.                                                                                                                                                                   |
| `shared_rm {paths \| prefix}` and `shared_archive {prefix}`          | See [lifecycle](#4-lifecycle-without-the-user).                                                                                                                                                        |

**The machine's cache.** Fetched bodies stay until the machine's copy passes its cap, which
starts at today's 2 GiB. Past the cap, the least recently fetched files that are unchanged go
back to stand-ins. A file the machine changed is never evicted before it is uploaded.

**The orchestrator on the control plane** (the desktop) sees the full, plain folder, as today:
its machine is where the bodies are, so nothing is lazy there. A hosted orchestrator runs on a
machine like any worker and gets the same view and tools. A desktop orchestrator's tools answer
from the log, so `shared_ls` sorted by size or age is the way to manage the folder, not `du`.

**Writes** need nothing new from the agent. It writes a plain file. The machine's host notices,
by a watcher with a listing every few minutes as the safety net, uploads the body (by link, or
through the connection), and asks the control plane to log the change.

## 3. Writes, conflicts and consistency

- **One order.** The control plane's log decides. A change is logged as "path from version A to
  hash H". If A is still the latest, it becomes the next version. Cross-machine clocks stop
  deciding anything.
- **A conflict** is a change whose A is no longer the latest, because another thread logged
  first. The later arrival still wins in the folder: the write has already happened on the
  writer's disk, so it can't be refused. The version it replaced is kept for fourteen days, and
  both threads are told by name: "your write of `plan.md` replaced thread X's version 811;
  `shared_restore` brings it back". This replaces today's "later modification time wins" without
  conflict files, which agents ignore.
- **Atomic writes when an agent wants them.** For a ledger or a lock, a tool writes only if the
  path is still at the version the agent read, and otherwise answers the conflict. It is optional
  and covers the few cases where a lost write matters.
- **What happens to `shared_wait`:** `shared_get` with `waitSeconds` takes its place. The wait is
  for the log, not for bytes on every machine, so it ends as soon as the writer's upload is
  logged. A report still waits for its own machine's uploads, as it does today.
- **Consistency an agent can rely on:** once `shared_get` answers, the file is here at that
  version. A file it reads without fetching is whatever version its copy last fetched.
  `shared_status` says how far behind the listing is, normally less than a second, since changes
  are pushed.

## 4. Lifecycle without the user

**What agents and the orchestrator can do,** each a tool on the thread's workspace:

- List by size, age, writer and last read (`shared_ls`). "Last read" is the last fetch or
  tool read, because a local `cat` of a body already fetched is invisible.
- Delete (`shared_rm`). Restorable for fourteen days.
- Archive a prefix (`shared_archive`). It leaves the live listing, so no machine sees or fetches
  it, but it stays listed with `archived: true` and is restorable. It is deleted after thirty
  days, as already decided for feature folders.
- Restore a version or an archived prefix.

The orchestrator's digest gets a short weekly line when the folder is past half its budget: the
five largest prefixes, by age and last read, and a suggestion of what to archive. It acts on it
like any other digest item.

**What is pruned automatically:**

| What                                  | Rule                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Earlier versions                      | Fourteen days after being replaced. When the store needs room, oldest replaced first, never a current version (phase 0, built). |
| Deleted files                         | They are earlier versions, under the same rule. The separate seven-day trash goes away.                                         |
| Archived prefixes                     | Thirty days after archiving.                                                                                                    |
| Feature folders                       | Archived seven days after the feature is done (already decided).                                                                |
| Machine caches                        | Least recently fetched first, past the machine's cap. With the machine when it is removed.                                      |
| Agreement records of removed machines | With the machine, as today.                                                                                                     |

**The one case that asks the user:** removing something before its time when that can't be
undone. That covers three things: deleting under `keep/`, the pinned shelf that never expires;
purging a version early (a secret written into the folder, say); and the folder passing its
budget when only kept or recent files are left to remove. The orchestrator asks "Can I delete
`keep/old-benchmarks/` (1.2 GiB, not read in 40 days)?" with its recommendation. Everything else
is reversible for at least fourteen days, so agents do it without asking.

**Size limits, now that size doesn't cost every machine a download:**

| Limit                     | Today                   | Then                                                                          | Why it stays                                                                                                             |
| ------------------------- | ----------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| One file                  | 64 MiB                  | 64 MiB through the connection; 1 GiB by direct link                           | A single upload has to finish, and a 1 GiB body through base64 RPC would block the connection.                           |
| Files per workspace       | 5,000, a silent cut-off | 50,000, with a notice at 80%                                                  | The listing goes to every machine; at 50,000 files it is about 2 MiB compressed.                                         |
| One machine's copy        | 2 GiB, then refuses     | 2 GiB cache, then evicts                                                      | A machine's disk is finite, but eviction replaces refusal.                                                               |
| A workspace's live folder | None                    | A budget: 20 GiB on the desktop by default, set by the deployment when hosted | It is the cost of the store. Past it the orchestrator is told to tidy, never blocked. ([Question 2](#questions-for-you)) |
| Earlier versions          | 4 GiB                   | A quarter of the budget, pruned as above                                      | Keeps a run-away writer, such as an append-only log, from costing more than the folder.                                  |

## 5. Security

- **Only its own workspace.** A machine never asks for a body by itself. Agents' tools are
  served by the control plane for the calling thread, and the control plane pushes bodies only for
  workspaces with an unfinished thread on that machine, as the sync does today. A link is signed
  for one key, under that workspace's prefix, for one method, for minutes, and the control plane
  issues it only after checking that the hash is in the workspace's log. Keys are per workspace
  and bodies are not deduplicated across workspaces, so a hash can't be used to probe another
  workspace's content.
- **No store credentials on a worker.** Only the control plane holds the object store's token,
  and in the deployment read for this note, even that is scoped to its workspace by the store's
  proxy. A worker holds at most a link for one key, and none at all until direct links exist.
  An upload link fixes the expected SHA-256, and the store or the control plane checks it, so a
  link can't plant other bytes.
- **No secrets in the folder.** Credential-shaped names are held back from the sync, as today.
  Logging a change adds a scan of text bodies for credential-shaped content (private key blocks,
  provider and forge tokens, cloud access keys), which holds the file back and tells the writer.
  A secret that got in anyway is the purge case above, and it asks the user.
- **Unchanged:** machines shared by workers of one workspace see that workspace's copy, and
  reviewers' read-only scope is still the rethink's "next 4".

## 6. Migration and phases

**Migration from today's mirrors.** A host that names a new `shared-lazy` feature gets the lazy
view; an older host keeps today's full mirror, and both work against the same log. On the first
lazy round, a machine's existing full mirror isn't thrown away. Every file whose hash matches the
log becomes a fetched file in the cache, and the cache cap then evicts the least recently used.
So nothing is downloaded again and nothing is lost. The control plane's own folder doesn't change
on the desktop. A hosted control plane's folder becomes a cache of the object store once phase 3
is on.

| Phase | Pull request                                                                                                                                                                                                                                                                                                            | Repo                         |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 0     | The store of earlier versions prunes itself: fourteen days, and oldest first for room, never a current version. Open as gram #1186.                                                                                                                                                                                     | gram                         |
| 1     | The log as the listing, plus the management tools: `shared_ls` (size, age, writer, last read), `shared_history`, `shared_restore`, `shared_rm`, `shared_archive`, and the digest's tidy line. Works with today's full mirrors.                                                                                          | gram                         |
| 2     | Lazy machines: pushed log changes in place of the 5-second listing, small and named files at once, `.gram-remote` stand-ins, `shared_get` with a wait (and `shared_wait` deprecated), the machine cache with eviction, migration of existing mirrors. Behind the `shared-lazy` host feature, so old hosts keep working. | gram                         |
| 3     | The body store interface with an object store implementation, using the existing object-store contract (bodies through the control plane), with the hosted control plane's folder becoming a cache with eviction. The optional `links` call for direct transfer comes later, if needed.                                 | gram                         |
| 4     | A hosted deployment turns it on: the shared folder's prefix and its lifecycle in the store, a per-organisation budget, and its gram pin moved to phase 3. Direct links, with worker egress to the store, only if question 1 says so.                                                                                    | the hosted deployment's repo |
| 5     | Feature folders and their lifetime (the rethink's step 3), the `keep/` shelf, the workspace budget and the "can I delete this?" question.                                                                                                                                                                               | gram                         |

Phases 1 to 3 each stand alone and leave a working folder. Phase 2 is the largest, at about two
weeks. Phase 4 waits on phase 3. Lazy machines (phase 2) also end a full re-copy each time a
machine without a disk of its own resumes.

## Tools that write

Built in phase 1. `shared_restore` is for the orchestrator and workers. `shared_rm` and
`shared_archive` are the orchestrator's alone, because who wrote a version is inferred (the one
unfinished thread on the writing machine), never recorded by the writer.

**What always holds**, each kept in one place in the code:

1. **No step destroys bytes it hasn't checked.** Every write and delete in a copy of the folder,
   a sync's and a tool's, on the control plane and on a machine, first moves the file out of its
   path by one rename into a bin in the trash marked held. It hashes the file there, and goes on
   only if that is the hash it was decided for. Any other file is put back.
2. **Nothing is ever placed over a file.** A file gets its place by a hard link, which fails when
   the name is taken. A file another writer made meanwhile stays, and the step is refused. The
   name the file came in under is removed at once, under the same lock. Each upload comes in under
   a name of its own, never opened over an existing file, and what a stop left of earlier uploads
   is unlinked when the folder is first opened. One part at a time writes to an upload, and its
   handle is closed before the next begins. So nothing can write to a placed file through another
   name or a handle left open.
3. **A delete is carried out only on the hash it was decided for**, in the round's plan and again
   in the folder.
4. **A path is in the folder by its real folders when the step acts**: plain folders, each spelled
   exactly as the folder has it, held open for the step. A name the folder has in another spelling
   (case, Unicode form) is refused, never taken as absent.
5. **A destructive step follows a record on disk that undoes or explains it.** A held bin's name
   says its file is out of its path, and the folder's next opening puts it back. A body is flushed
   to disk, the file and then its folder, before the store counts it as kept. A tool's tombstone
   is committed to disk before the file moves.
6. **The store drops nothing it can't account for**: nothing before the folder has been listed
   since the store started, and never a path's latest version, a body the last listing found on
   disk, or one a job or a tool's call under way holds.
7. **What a tool says is restorable is in the store, by its hash.** A file is deleted only once
   its body is kept, and an archived file is listed only while the store holds that body.

**`shared_rm` and `shared_archive`, per file at version S:**

1. The store keeps S's body from the file, flushed to disk, or the file is left and reported.
2. The log gets the tombstone, in a commit that is on disk before the next step.
3. The folder takes the file out and hashes it. If it is S, it stays in the trash. If it is
   another file, it goes back, the log gets S's entry again, and the file is reported as changed.

A stop after step 2 leaves the file in place, and the next listing logs it back. A stop during
step 3 leaves the file held, and the folder's next opening puts it back. After step 3 the file is
in the trash and S is in the store.

**`shared_restore` of version T over the current version C:**

1. T's body is found: in the store, hashed before it is trusted, or else as a private copy of a
   file the trash holds for that path that hashes to T, which takes no room in the store.
2. The store keeps C's body from the file, flushed to disk, or nothing is touched.
3. The folder takes the current file out and hashes it. If it is C, T gets the path by a hard
   link, and C stays in the trash. If it is another file, or a file was made at the path
   meanwhile, nothing is replaced and the restore is refused.
4. The log gets the restore entry.

The restored file and the one it replaces are both counted against the folder's room, and a
restore never makes room by emptying the trash. A stop during step 3 leaves C held, or T in
place with C held: the folder's next opening puts C back unless the path has a file, and the
next listing logs what the path holds.

**How long.** A deleted version is kept at most fourteen days and an archived one at most thirty.
When the store needs room it drops earlier versions sooner, those replaced longest ago first, an
archived one counting as replaced sixteen days later than it was, as phase 0 decided. Nothing a call has kept is dropped before the call
ends. The tools say "at most", `shared_ls {archived: true}` lists only what the store holds now,
and a restore whose body is gone says so.

**With the sync:**

- A tombstone stands for the one version it removed. A round reads the tombstones after listing
  both sides.
- For a path the control plane lacks, the tombstone's rule comes first. A machine holding exactly
  the removed version has it deleted, however many such deletes there are and whatever the two
  last agreed. So has a machine that missed the last changes: one still holding what the two last
  agreed, when that is one of the path's twenty latest earlier versions whose body the store
  holds. Nothing is lost by that delete, and the tool's delete isn't undone by a machine that was
  away. A machine holding anything else holds an edit, which goes up.
- When the tombstones can't be read in time, the round leaves every file the control plane lacks
  as it is, neither deleted nor copied up, and counts each as still owed.

**Not covered:**

- A path being replaced is absent for as long as hashing the old file takes: a hard link can't
  replace, and Node has no call that swaps two names. A listing of the same folder looks at the
  path again once the step is done, so no round takes the gap for a delete.
- Linux names a held folder by its handle, so a folder swapped for a link during a step leads
  nowhere else. macOS has no such name in Node: the folder is checked again after each move,
  which finds a swap but doesn't prevent one. Only a process that can already write the user's
  files can make one.
- A file system without hard links (FAT, exFAT) gets a look and then a rename in place of the
  link. That is used only when a link beside the file fails the same way; a link refused for
  another reason fails the step.
- A file a round replaces on the control plane waits in the store's staging until the store has
  kept it, and a restart empties staging, as phase 0 built it. A stop in between loses that copy
  when the store didn't already hold the version.
- A writer that keeps a file open can still write to it after it was taken out. Those bytes are
  in the trash's copy, not in the hash the step took.
- A machine's mirror keeps no versions. A file a round replaces there is dropped once the round
  has checked that it is the version it had seen.
- Other log entries are committed as the rest of the app's are (`synchronous=NORMAL`). A power
  loss can drop one, and the next listing logs what the folder holds.

## Phase 2 as built

A host started with `GRAM_HOST_SHARED_LAZY=1` names `shared-lazy` and keeps a lazy copy. Without it,
every copy stays today's full mirror. Both kinds of machine work against the same folder.

- **What a machine gets at once:** the bodies of files of 256 KiB or less (newest first, up to
  64 MiB), of files it already holds (an existing mirror is kept as it is), of files asked for, and
  of files whose stand-in's name would be too long to hold. Every other file gets a
  `<name>.gram-remote` stand-in, placed 50 a round step, after the small files have come down.
- **`shared_get {paths | prefix, waitSeconds}`** asks for files, and the machine's next rounds bring
  them. `shared_wait` is gone. `shared_status` and the session note count stand-ins apart from
  files that have arrived.
- **Named files:** before a message or a brief reaches a thread on another machine, the files it
  names as `<shared>/…` are brought there, for at most 30 seconds (10 for a steer), a second apart,
  and only while rounds still bring them.
- **The cache:** past the copy's cap (2 GiB), files the two sides agree on and neither changed go
  back to stand-ins, those asked for longest ago first. Only an idle file goes: no other name, not
  written in the last 10 minutes, and held open by no process, which only Linux can tell, so a
  machine on another system never evicts. The file is hashed where it is, the stand-in placed
  beside it, and the file taken out by one rename, then dropped only if it is still the very file
  hashed and still idle; otherwise it is put back, or its path is held until it can be.
- **What always holds:** a stand-in is never sent up as the file, and a broken or renamed one is
  never read as a delete. A moved stand-in is put back where it stands. A stand-in's removal is a
  delete of exactly the version it names, and only after two rounds in a row find it gone, which the
  per-machine record keeps across restarts.

Measured on one synthetic folder of 920 files and 110 MiB (640 notes of 1 to 13 KiB, 40 JSON files
of 40 to 160 KiB, 240 frames of 300 to 600 KiB), a fresh machine downloads:

|           | Bodies  | Files | Stand-ins |
| --------- | ------- | ----- | --------- |
| Full copy | 110 MiB | 920   | 0         |
| Lazy copy | 8.1 MiB | 680   | 240       |

**Not yet, and why:**

- Changes are still found by listing both sides every 5 seconds, not pushed from the log. Laziness
  cuts the bytes; pushing would cut the latency, and is a step of its own.
- A fetch reads the control plane's current file, as a round's copy does, not a body by hash from
  the store. That comes with phase 3, when the control plane's folder becomes a cache of the store.
- What a machine asked for is kept in the control plane's memory, so a restart forgets it. The
  bodies stay, and only the order of eviction loses it.
- A copied stand-in reads as a moved one, so removing the original after a copy puts it back.
- A write to a path that holds only a stand-in (`>>` included) makes a new file that goes up as the
  whole file: a write after the fact can't be told from a replace. The version it replaces is kept,
  and the writing thread and the orchestrator are told by name, with `shared_restore` to bring it
  back. Decided 3 December 2026: such a write stays an edit, with the notice, rather than held back.

## Decided here, and why

- **No FUSE, mount or shim.** None works across macOS, Linux and containers without privileges.
- **Stand-ins beside the file, not in place of it.** A wrong byte at a real path is worse than a
  missing file: scripts and viewers would read the stand-in as content.
- **Small files eagerly.** They are nearly all of what agents read and almost none of the bytes.
- **The log orders writes; the later arrival wins; the loser is kept and both are told.** A
  refusal isn't possible for a plain file write.
- **One body store for current and earlier versions,** so a restore and a fetch are the same
  read, and there is one thing to prune.
- **Provider-neutral.** The object store is the existing HTTP contract. The deployment maps it
  to its own cloud.

## Questions for you

1. **Hosted bytes: an object store, or a disk on the control plane's host?** I recommend the
   object store the deployment already has, behind Gram's existing contract, with bodies passing
   through the control plane. It needs no new cloud resource and no change to what worker
   machines may reach. It also costs roughly a third of a disk's price per GB, with no capacity
   to plan. The decision that is yours comes later: whether to let worker machines download
   straight from the store by short-lived links. That is faster, but it opens their egress to
   the store's endpoint. I recommend not doing it until transfer through the control plane is
   measured to be the bottleneck.
2. **The default budget for a workspace's folder.** I recommend 20 GiB on the desktop as a soft
   budget: the orchestrator is told to tidy at 80%, and nothing is ever refused. A hosted
   deployment sets its own, per organisation, since that is its storage bill.
3. **An early purge of a version, such as a leaked secret, can't be undone.** I recommend only
   you can confirm it, when an agent asks. Agents may delete and archive freely, because both are
   reversible for fourteen days.
