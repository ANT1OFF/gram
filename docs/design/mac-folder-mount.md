# A folder from this Mac in a hosted workspace

[Up: lending this machine](personal-device.md) · [Mock](mocks/folder-mount/brief.md)

Status: design approved on 28 November 2026. Johan approved the read-only copy, the mock's
direction B and the organisation's `copies` setting on by default. Nothing here is built yet. The
build's pull requests get an independent security review before they merge, as the lending device's
did.

[Lending this machine](personal-device.md) lets a hosted thread run one command or read one file on
the person's computer, each asked on the computer, only for the thread the person is writing to,
and only while they are there. That serves a thread that needs one fact from the Mac. It doesn't
serve the work a hosted workspace mostly does: workers on the hosted server's own machines, which
`grep`, build and test against a folder for an hour while nobody watches. None of them may use a
lent device ([open decision 4](personal-device.md#10-open-decisions)), and none could do that work
one asked read at a time.

This note designs how a folder the person picks on their computer becomes available to the threads
of one hosted workspace, compares three ways of doing it, and recommends one: **a read-only copy,
sent by the computer and kept up to date while the person is there**.

## Contents

1. [What it has to do](#1-what-it-has-to-do)
2. [Three ways](#2-three-ways)
3. [The recommendation: a read-only copy](#3-the-recommendation-a-read-only-copy)
4. [The protocol](#4-the-protocol)
5. [What the device enforces](#5-what-the-device-enforces)
6. [What the control plane and the host enforce](#6-what-the-control-plane-and-the-host-enforce)
7. [Threat model](#7-threat-model)
8. [What this does not protect against](#8-what-this-does-not-protect-against)
9. [Build order and the acceptance test](#9-build-order-and-the-acceptance-test)
10. [Open decisions](#10-open-decisions)

## 1. What it has to do

- A folder the person picks appears in every session of one hosted workspace, its workers' on the
  hosted server's own machines included, as an ordinary folder that `ls`, `grep`, `rg`, an editor
  and a build can read.
- It stays current enough to be useful while the person works, and says how current it is.
- The person decides, once, in a window the app's main process owns, with what will go and who can
  read it in front of them. Nothing the server or an agent says widens it.
- Credentials never leave: `.env` files, keys, certificates, token files and the credential
  folders are refused by the computer, whatever the server or the organisation's policy says.
- The computer can sleep, lock, lose the network or quit at any moment, and nothing on the server
  hangs or breaks because of it.

The rule from lending stands: **the machine decides**. Limits that protect the person are enforced
by the app's main process from facts it holds itself; limits that protect the organisation by the
server.

## 2. Three ways

### A. A read-only copy: a snapshot, then updates

The computer walks the folder once, sends every file that passes its checks, then watches it and
sends what changes. The control plane keeps the copy with the workspace's data and gives each host
running a thread of that workspace a read-only mirror, the way it already mirrors the
[workspace shared folder](../AGENTS_AND_FEATURES.md#workspace-shared-folder), one way only.

| Concern                    | How A handles it                                                                                                                                                                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent                    | Per folder and per workspace, once, in a main-owned window that lists the count, the size, what is left out and who can read it. A new workspace needs a new decision. **Stop copying** deletes it on the server.                                  |
| What the device enforces   | It chooses every byte: the server can only name a copy the device offered, never a path. The same walk and read checks as an asked read, the credential names, `.git`, files Git ignores, a content check for keys, its own size limits, presence. |
| Secrets                    | Refused by name and by content before anything is sent; the decision lists what was held back, by name. A file that later gains a key-shaped line stops being sent and is deleted from the copy.                                                   |
| Size and quota             | 64 MB a file, 20,000 files and 2 GB a copy, enforced on the computer before sending; 5 GB per person and workspace, and the organisation's quota, enforced by the server; the host counts the mirror against its disk.                             |
| The Mac sleeps or goes off | Updates stop with the device connection. The copy stays as it was, marked with the time of its last update; agents keep working against it. On return the device sends only what changed since the manifest both sides agreed on.                  |
| Conflicts                  | None: one writer. The mirror on a host is read-only to its agents; a file changed there is put back from the copy at the next round and nothing goes to the computer.                                                                              |
| Fit                        | Every thread reads it with its ordinary tools, at local speed, with no ask per file. Workers can use it, which is the point.                                                                                                                       |
| Cost                       | A standing copy of the person's files on the server, readable by every member and agent of the workspace, and sent to models as agents read it. The decision has to say that plainly, and the person can't verify deletion.                        |

### B. Two-way sync

As A, plus agents' writes in the mirror come back to the computer, with the later write winning as
in the shared folder.

| Concern                    | How B handles it                                                                                                                                                                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent                    | The same decision, plus "agents may change and delete files here". There is no per-write consent that could work: a build writes thousands of files.                                                                                                                          |
| What the device enforces   | Names it refuses to write (`.git`, credential names), a rate. It can't judge what a written file means.                                                                                                                                                                       |
| Secrets                    | As A on the way out. On the way in, nothing stops an agent writing a file the person's tools then trust: a `.envrc`, a `package.json` script, a Git hook outside `.git` that a tool installs, a `Makefile`.                                                                   |
| Size and quota             | As A in both directions, plus the computer's own disk: a runaway agent can fill it.                                                                                                                                                                                           |
| The Mac sleeps or goes off | Writes queue on the server and land when it comes back, possibly hours later and over the person's own edits.                                                                                                                                                                 |
| Conflicts                  | Real ones: the person and an agent edit the same file; the agent deletes what the person just made. Later-write-wins loses work; anything better is a merge tool.                                                                                                             |
| Fit                        | Lets an agent hand work back. Git already does that, with review: the agent pushes a branch and the person pulls it.                                                                                                                                                          |
| Cost                       | It breaks the rule this design rests on. Every write is an act on the person's disk that nobody asked them about, by a model that reads untrusted text, and the next command the person runs there (`npm test`, `direnv`) runs what the agent wrote. **Not in this version.** |

### C. On-demand reads through the device protocol

No copy. The host mounts the folder as a file system (FUSE, or a shim in the tools) whose every
read becomes a `device.files.read` or `device.files.list` on the computer, as an asked read does
today.

| Concern                    | How C handles it                                                                                                                                                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Consent                    | Either each read is asked, which a `grep -r` turns into thousands of asks, or reads are not asked, which is the "reads without asking" rule the [security review cut](personal-device.md#no-rule-skips-the-ask): a silent copy of the folder, one file at a time, behind a filter not built for it. |
| What the device enforces   | The same read checks as today, per read; it sees every path the agent touches, which is good for a record and poor for speed.                                                                                                                                                                       |
| Secrets                    | As today: names refused, `.git` refused, 1 MiB a read.                                                                                                                                                                                                                                              |
| Size and quota             | Nothing stored, but every build reads the folder again over the person's uplink.                                                                                                                                                                                                                    |
| The Mac sleeps or goes off | Every read fails at once. A build half-way through sees files vanish; tools that cache file lists misbehave. The work stops whenever the person closes the lid.                                                                                                                                     |
| Conflicts                  | None, but no consistency either: a read during a save gets half a file.                                                                                                                                                                                                                             |
| Fit                        | Today's tools already do this for the person's own thread, one asked file at a time, and that stays. As a mount it needs FUSE on the host, which a hardened container without user namespaces doesn't have, and it needs a device turn, which workers never get.                                    |
| Cost                       | Either unusable (asked) or the cut rule back (unasked), with the Mac on the critical path of every build. **Not as a mount.**                                                                                                                                                                       |

### The choice

**A**, read-only, first. It is the only one of the three that lets a worker use the folder at all
while keeping "the machine decides": the computer chooses every byte that leaves, and nothing comes
back. B can follow later in the shape that already works for code, a change the agent proposes and
the person applies on the computer, not a sync. C stays what it is today: the asked single read,
for the thread the person is writing to.

## 3. The recommendation: a read-only copy

### The flow

1. On a hosted workspace's row in Settings → Machines → Hosted servers, the person chooses to copy
   a folder ([the mock](mocks/folder-mount/brief.md) draws two places for it). The system's folder
   picker opens from the main process; no renderer passes a path.
2. The main process walks the folder ([what is sent](#what-is-sent)) and opens **the decision**, a
   window it owns, like the ask: the folder's real path, the server's address, the workspace's name
   marked as the server's word, how many files and bytes will go, what is left out and why, who can
   read the copy, and that changes follow while the person is here and nothing comes back. Allow
   takes a pointer click after the content has shown a full second, as the ask does.
3. The device offers the copy in its hello (`copies: [{ id, label, files, bytes }]`) and the
   control plane asks for it (`device.copies.follow`). The device streams the snapshot, then changes.
4. The control plane keeps the copy at `<data>/lent/<device>/<copy>/` and mirrors it to every host
   running a thread of the workspace, under the host's folder at `lent/<label>/`, beside the shared
   folder. Each session is told the copy's path, whose computer it is from, that it is read-only and
   how current it is.
5. **Stop copying**, **Stop lending**, signing out, or forgetting the server deletes the copy on the
   server and its mirrors. **Pause updates** keeps the copy and sends nothing until resumed.

### What is sent

The device decides, by its own checks, at the snapshot and at every change:

- **Only regular files** with one hard link, found by the same walk an asked read uses
  ([folders](personal-device.md#folders)): relative names, no `..`, links never followed (a link is
  left out and listed as one), every file on the folder's device, the folder's device, inode and
  birth time checked at the start of each round.
- **Never** `.git` (the folder or a file of that name) or anything in it, nor any name the
  credential check knows ([`credential-paths.ts`](../../packages/contracts/src/credential-paths.ts):
  `.env*`, `*.env`, keys, certificates, token files, the credential folders), judged on every name
  of the path, without case.
- **Not files Git ignores**, when the folder is in a Git work tree, as `git ls-files --others
  --ignored --exclude-standard` names them, run by the main process with no hooks, no config from
  the folder and no environment but `PATH`. That leaves out `node_modules`, builds and, most often,
  local secrets. The credential names are refused whatever `.gitignore` says.
- **Not a file whose contents look like a credential**: a private key block, a well-known token
  prefix, a URL that signs in, `password=` in a connection string, the same shapes the environment
  filter uses ([running a command](personal-device.md#running-a-command)). The file is held back and
  named in the decision and on the copy's row, so the person can move or rename it. This catches
  shapes, not meaning, and the note says so.
- At most 64 MB a file, 20,000 files and 2 GB in a copy. Over that, the decision says so before
  anything goes, and a copy that grows past it stops taking changes until it is smaller.

### Updates and presence

- The device watches the folder (FSEvents on macOS, inotify on Linux), waits for two seconds of
  quiet, then sends a round: each changed file read whole by the checked read, with its SHA-256 and
  size, and each deleted name. A file that changes while it is read is retried at the next round,
  so a half-saved file is never sent.
- Updates follow lending's presence exactly: they stop when the device connection closes (lock,
  sleep, user switch, five minutes idle, quit, sign-out). The copy stays on the server as it was,
  with the time of its last round. There is no grant: a copy is something the person published,
  not a request answered, so it needs no turn. But nothing is sent while the person is away.
- After the app quits, the copy is kept on the server, and updates resume only after **Resume**
  in a main-owned decision, which checks the folder is still the one picked (device, inode, birth
  time), as resuming lending does. A copy not resumed in 7 days is deleted by the server.
- The device keeps the manifest both sides last agreed on, authenticated as the lending settings
  are, so a return sends only differences and a delete made while away is carried.

## 4. The protocol

Two calls join `DeviceRpcs`. No existing call changes, and neither carries a path from the server.

| Call                     | Payload               | Answers                                                                                                                                                                                                     |
| ------------------------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `device.hello`           | –                     | as today, plus `copies: [{ id, label, files, bytes }]` for copies the person allowed for this workspace                                                                                                     |
| `device.copies.follow`   | `{ copyId, since? }`  | stream: `begin { manifest? }`, `file { path, size, sha256, mtime, bytes }` (chunked, at most 1 MiB a frame), `delete { path }`, `round { at, files, bytes, heldBack }`, `paused { why }`, `stopped { why }` |
| `device.copies.withdraw` | –, sent by the device | the person stopped a copy: the control plane deletes it and its mirrors and answers when it has                                                                                                             |

- `copyId` is opaque and must be one the hello offered; any other is refused. `since` is the
  manifest hash the server holds, so the device can send differences; a hash it doesn't know gets a
  full snapshot.
- `path` is relative, `/`-separated, printable, with no `..`, and the control plane refuses any
  frame that breaks that, whatever the device sent. The host writes under `.gram-incoming` and moves
  each file into place whole, as for the shared folder.
- `heldBack` counts, never names, what the device left out: the names stay on the computer.
- The device ends the stream itself on presence loss, a failed token renewal or a check that
  fails (the folder replaced), with `stopped { why }` from a fixed set (`away`, `folder-changed`,
  `over-limit`, `withdrawn`, `paused`).

## 5. What the device enforces

- **It chooses every byte.** The server can't name a file, a path or a folder. It can only ask to
  follow a copy the person allowed, and stop following it.
- **Decisions are the main process's**: starting, resuming and widening a copy happen in its own
  windows; stopping, pausing and deleting act at once, since they only narrow. No renderer, local
  or hosted, carries a path, a setting or an answer.
- **The walk and the read** are lending's ([folders](personal-device.md#folders)), with the same
  stated limit off Linux: a swap timed between the checks by a process already running as the
  person can still win there.
- **Credentials**, `.git`, ignored files, key-shaped contents, links, hard links, non-files, size
  limits: [what is sent](#what-is-sent).
- **Presence**: lending's; no round is sent while the connection is closed.
- **Its own record**: the local activity log gets one line per copy started, resumed, paused and
  stopped, and per round (files, bytes, held back), never names of what was held back and never
  content.
- **A per-server limit**: at most 1 GB sent in an hour across that server's copies; past it,
  rounds wait and the row says so. A server that asks to follow faster than that gets nothing more.

## 6. What the control plane and the host enforce

- **Policy.** The workspace listing gains `copies: "off" | "on"`, a setting the organisation
  owns, **on** unless an admin turns it off ([decision 7](#10-open-decisions)). This is the organisation's choice;
  the person's own consent is the decision on their computer, and both have to allow a copy. With
  it off, the front refuses `device.copies.follow` and the app doesn't offer copying.
  The decision hook is asked, action `device.copy`, with the person, device, workspace, label,
  files and bytes, before a copy is followed and at each resume; the event sink gets
  `device.copy.started`, `device.copy.round` (counts and bytes, no names), `device.copy.paused`,
  `device.copy.stopped` and `device.copy.deleted`.
- **Quota.** 5 GB per person per workspace, or the organisation's figure if lower; a round that
  would pass it is refused and the copy stays as it was.
- **Read-only mirrors.** A host writes the mirror itself; agents get it as a directory they may
  read and not write (Claude Code's and Codex's read-only directories; for OpenCode, its path is
  named and not granted). File modes are `0444`/`0555`, which an agent running as the same user can
  change: the boundary is that nothing flows back, not the mode. Each round puts back any file an
  agent changed and removes any it added.
- **Who reads it**: every thread of that workspace on the server, workers included, and the
  members who can read those threads' transcripts. No other workspace's host gets the mirror.
- **Deletion.** Stopping a copy, the device withdrawing it, the person signing out, the policy
  turning off or 7 days without a resume deletes the copy and every mirror; hosts not connected
  delete theirs when they next connect, before any session opens. The device can't verify any of
  this; it is the server's promise, and the decision says so.
- **Never hanging.** A session's open doesn't wait for a copy: it starts with whatever is mirrored.
  An agent that reads the copy while a round lands reads whole files, old or new.

## 7. Threat model

Who might attack: the agent (through instructions injected into what it reads, the copy included),
another member, a compromised or malicious server, someone holding a stolen sign-in, and a folder
whose contents the person didn't look at closely.

| #   | Threat                                                                                                               | What stops or limits it                                                                                                                                                                                                                                  | What remains                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1  | **A credential in the folder** leaves the computer: `.env`, a key, a cloud credentials file, a token in a script.    | Refused by name on every path segment, by `.git`, by Git's ignore rules and by content shape, before sending. The decision lists what was held back, by name, on the computer only.                                                                      | A secret in a file with an ordinary name and no recognisable shape (a password in `notes.txt`). Stated in the decision: "Gram can't see every secret." |
| F2  | **A compromised server asks for more** than was lent: another folder, a path outside, the whole home folder.         | The protocol has no path from the server. It may follow only a copy id the hello offered; the device picks every file by its own walk.                                                                                                                   | None known.                                                                                                                                            |
| F3  | **Path tricks**: a link out of the folder, a hard link to `~/.ssh/id_ed25519`, a folder swapped for a link mid-walk. | Links never followed; one-link regular files only; device, inode and the walk of [folders](personal-device.md#folders); the folder's identity checked each round.                                                                                        | Off Linux, a swap timed between the checks by a process already running as the person.                                                                 |
| F4  | **Data published by accident**: a draft, a database dump or a downloaded file saved into the folder later.           | Updates only while the person is there; each round's counts in the row and the local log; **Pause updates**; size limits; content check.                                                                                                                 | Anything ordinary-looking the person saves there, within seconds. The decision says changes follow.                                                    |
| F5  | **An agent writes into the mirror** to reach the computer, or to plant text another thread then trusts.              | Nothing flows back. The host puts back changed files and removes added ones at each round. Mirrors are per workspace.                                                                                                                                    | Between rounds, a planted file can be read by another thread on the same host. The mirror is no more trusted than the agent's own files.               |
| F6  | **Other members and the organisation read it.**                                                                      | Said in the decision before it is allowed: every thread and member of the workspace, and its admins. The organisation's `copies` setting; the hook and the sink.                                                                                         | People skim. The copy also goes to whichever model the agents use.                                                                                     |
| F7  | **The copy outlives the person's intent**: kept after Stop, in a host's disk, a snapshot or a backup.                | Stop deletes at once and on every host before its next session; 7 days without resume; the sink records the deletion.                                                                                                                                    | The device can't verify deletion, and the server's backups and the hosts' disk snapshots are out of its reach. Stated in the decision.                 |
| F8  | **Unattended use**: copies keep flowing from a laptop nobody is at.                                                  | Rounds stop with presence; resume after a quit is a decision.                                                                                                                                                                                            | What was copied stays readable to unattended workers. That is the feature; the person chose it.                                                        |
| F9  | **A stolen sign-in** starts a copy.                                                                                  | Starting a copy is a main-owned decision on the computer; the server can't start one. Device tokens are bound to the device key.                                                                                                                         | A thief who registers their own machine copies their own files.                                                                                        |
| F10 | **A flood**: a folder that churns (a build writing into it) uploads without end, or fills the server.                | Git-ignored files left out; 2 GB a copy; 1 GB an hour per server; 5 GB per person and workspace; the round waits for two quiet seconds.                                                                                                                  | A churning tracked file costs uplink until a limit is hit.                                                                                             |
| F11 | **The server lies** about the workspace, who reads it, or the quota.                                                 | The workspace's name is marked as the server's word; who can read it is said as the design's rule, not as the server's claim; the device's own limits don't depend on the server's.                                                                      | A dishonest server can show the copy to anyone. A copy is published to the server; the person trusts that server with it.                              |
| F12 | **Git's own machinery runs code** while the device lists ignored files.                                              | `git ls-files` with hooks off, `core.fsmonitor` off, no config from the folder (`GIT_CONFIG_NOSYSTEM`, `-c` overrides), no environment but `PATH`, a timeout. Failing that, the folder is copied as if it had no ignore rules, and the decision says so. | Bugs in Git itself.                                                                                                                                    |
| F13 | **A replaced folder**: the picked folder deleted and another made with its name, or a volume mounted on it.          | Device, inode and birth time checked at every round and resume; a mismatch stops the copy (`folder-changed`) and asks again.                                                                                                                             | Where the file system keeps no birth time, the person picks again.                                                                                     |

## 8. What this does not protect against

- **A copy is publishing.** Once allowed, the files are on the server, on its hosts, in agents'
  context and at their model providers. Deleting the copy can't call any of that back.
- **Filters miss secrets.** Names, ignore rules and content shapes catch the common cases. A
  person who copies a folder full of private material has shared it.
- **The mirror's modes are not a boundary.** Agents run as the host's user; what holds is that
  nothing comes back to the computer.
- **The server is trusted with the copy.** The design keeps the server from choosing what is
  sent, not from misusing what was sent.

## 9. Build order and the acceptance test

Each a pull request whose head gets its own independent security review before it merges:

1. **Contracts**: `copies` in the hello, `device.copies.follow` and `.withdraw`, the frames, the
   fixed reasons, the sink events, `copies` in the workspace policy.
2. **The device side** in the shell's device module: the walk and filters (with the ignored-files
   listing and the content check), the watcher and rounds, the manifest, the limits, presence, the
   log lines. Driven by tests against a fake control plane.
3. **The decision window** and the Settings rows, from the approved mock.
4. **The control plane and host side**: the copy store, quota, policy, hook and sink, the
   read-only mirror beside the shared folder, put-back of changed files, deletion on every path,
   the session note.

The acceptance test, in CI with the fake agent, a headless control plane, the test front and the
device service in-process:

- a folder copied to a workspace appears, read-only, to a worker on a host, and a change on the
  computer reaches it;
- `.env`, a key file, a hard link to a file outside, a link, `.git`, an ignored file and a file
  with a private-key block never leave the computer, and the server never learns their names;
- closing the device's side stops rounds, the copy stays readable with its time, and a return sends
  only the difference;
- a follow for a copy id the hello didn't offer is refused, and no frame with an absolute or
  climbing path is written by the host;
- an agent's change in the mirror is put back at the next round and never reaches the computer;
- Stop deletes the copy and every mirror, and a host that was offline deletes its mirror before
  its next session opens;
- with the organisation's `copies` setting off, nothing is offered or followed.

## 10. Open decisions

1. **Which threads read a copy.** Default: every thread of the workspace, workers included, said in
   the decision. The alternative, one thread at a time, keeps out the workers that are the reason
   for it.
2. **Ignored files.** Default: left out, with no switch. A switch to include them would need its
   own warning and its own review.
3. **An agent asking for a copy.** Default: it can't; it can say in the thread that it needs one.
   A tool that opens the decision on the computer is possible, as the ask is, but it is one more
   way for text the agent read to put a decision in front of the person.
4. **Writing back.** Default: not in this version. A later version would let an agent propose a
   change (a patch or a branch) that the person applies on the computer, with a decision per change,
   not a sync.
5. **Retention.** Default: 7 days without a resume, then deleted. Longer keeps work going over a
   holiday; shorter limits what a forgotten copy exposes.
6. **Where it starts.** Decided on 28 November 2026: in a group of its own, apart from lending,
   with Gram's own decision window (the mock's direction **B Copies of their own**, Johan).
7. **The organisation's `copies` setting when nobody has set it.** Decided on 28 November 2026:
   **on** (Johan). It is a consent setting, not a feature flag. Every member can offer a copy as
   soon as this ships, each copy still decided by its person on their computer, and an admin can
   turn it off; the event sink records every copy.
