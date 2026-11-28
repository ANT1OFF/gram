# Copy a folder from this Mac to a hosted workspace

The options, the trust model and the threat model behind this mock are in
[the design note](../../mac-folder-mount.md). The mock draws what a person sees in the desktop app.

## Problem

A hosted workspace's threads, and above all its workers, run on the hosted server's machines.
When one of them needs files that live only on the person's Mac (a folder of notes, a design
export, a repository's untracked work), today it can only ask for one file at a time through a
lent Mac. Each read is asked on the Mac, only for the thread the person writes to and never for a
worker, at most 1 MiB, and only while the person is at the Mac. No worker can `grep` or build
against a folder that lives here.

The person wants to say once: "this folder, read-only, for this workspace", and have every thread
of that workspace find a copy beside its work that stays current while they are around.

## Who and where

A person with the hosted features on, signed in to a hosted server, in Settings → Machines →
Hosted servers, on the workspace's row (where **Open**, **Lend this Mac…** and **Stop lending**
are today).

## Must show

- Where a copy is started, for a workspace that has no copy yet.
- The decision, drawn by the app and not by a page: the folder's real path, how many files and
  how much will go, what Gram leaves out and why (`.git`, files Git ignores, files whose names or
  contents look like credentials, links, files over the size limit), who can read the copy (every
  thread and member of the workspace, and the server's admins), and that changes on the Mac follow
  while the person is here and nothing comes back.
- A copy on its way, in step, waiting because the Mac is away (with the time of the last update),
  over a limit, and refused by the organisation.
- **Stop copying**, which deletes the copy on the server.
- Real numbers in the limits: 64 MB a file, 20,000 files and 2 GB a copy, 5 GB per person and
  workspace.

## Out of scope

- The hosted server's own pages, the thread's view and the agent's tools; the agent finds the
  copy as a folder (`lent/<label>/`) beside the workspace's shared folder.
- Two-way sync and writes back to the Mac: not in this version (the design note says why).
- Commands and single-file asks: unchanged, as built from the [hosted-device mock](../hosted-device/brief.md).
- Phone layout: copies are made in the desktop app only.

## Open questions

Defaults picked; each is an open decision in the design note.

- Who reads a copy: every thread of the workspace, workers included. Default: yes, said in the
  decision. The alternative, one thread at a time, keeps workers out, which is the point of it.
- When updates stop: when the Mac's device connection closes (lock, sleep, idle, quit), as for
  lending. Default: yes; the copy stays on the server as it last was, marked with its time.
- After Gram quits: the copy stays and updates resume only with **Resume**, as lending does.
  Default: yes.
- Files Git ignores are left out of a folder in a Git work tree. Default: yes, with no switch in
  this version.
- An agent can't start a copy. It may say in the thread that it needs one. Default: yes.
