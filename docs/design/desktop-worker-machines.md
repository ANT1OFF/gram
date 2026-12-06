# Workers of a desktop orchestrator on a hosted server's machines

[Up: other machines](../MACHINES.md) · [Embedding](../EMBEDDING.md#workers-own-machines) ·
[Lending this machine](personal-device.md)

Status: design, November 2026. Behind the hosted-features setting (`hosting.enabled`), like
every hosted call the desktop app makes.

An orchestrator in a Gram that runs embedded in a hosted server can give a heavy worker a machine
of its own (`spawn_worker`'s `sandbox`, [embedding](../EMBEDDING.md#workers-own-machines)).
The desktop app can be signed in to such a server, to send whole tasks there
([personal device](personal-device.md)), but its own orchestrator can't ask that server for a
machine: `sandbox` is refused with "Workers can't have machines of their own here". This note
covers that: with the app signed in to a hosted server that offers it, the desktop orchestrator's
`sandbox: {own: true}` (or `shareWith`) asks that server for a worker machine owned by the
signed-in person, the machine joins the desktop Gram as a remote host, the worker's worktree and
session run there, and the machine is released when the worker's work is over.

## 1. The pieces that exist

| Piece                        | Where                                                                 | What it does today                                                                                                           |
| ---------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `sandbox` on `spawn_worker`  | `orchestration/tools.ts` `workerSandbox`                              | Resolves picks against the provider's choices, asks for the machine, waits for it to join, places the worker by name.        |
| The provider                 | `embedding/on-demand.ts` `OnDemand`                                   | An `OutsideService` (URL and bearer token) from `GRAM_HOST_PROVIDER_URL`: only when Gram runs embedded.                      |
| Asking for a worker machine  | `embedding/worker-machines.ts`                                        | `POST /hosts/start` `{kind: "worker", owner, name, …}`; 409 over the person's total, 403/404 off.                            |
| Joining                      | `http/machine-routes.ts` `/machines/provision`, `host/provisioned.ts` | The provider registers the host's public key; the host dials the Gram's provisioned-host listener (TLS, public).             |
| Release                      | `embedding/worker-machine-release.ts`                                 | Every ten minutes, `POST /hosts/release` for a worker machine with no worker left at work.                                   |
| The desktop's sign-in        | `shell/modules/device/hosted.ts`                                      | OAuth with PKCE, refresh token in the keychain, a DPoP-bound access token narrowed per scope, held by the main process only. |
| The server's door to the app | `embedding/sent-work-port.ts`                                         | The desktop's Gram server (a utility process) asks the app over `parentPort`; the app makes the call with the sign-in.       |

Two things are missing on the desktop: a provider (there is no `GRAM_HOST_PROVIDER_URL`, and the
desktop's server holds no token), and a way in for the machine (the desktop is behind NAT, and its
joined machines dial it over Tailscale, which a hosted machine isn't on).

## 2. A second provider source: the sign-in

The orchestrator's `sandbox` code stops talking to `OnDemandHosts` directly. It talks to a
**worker-machine provider** with four calls (choices, start, status, release, plus stop) and a rule
for which joined machines are its own. There are two:

- **Embedded** (unchanged): `OnDemandHosts` over `GRAM_HOST_PROVIDER_URL`, naming the orchestrator
  host's owner in each call, as now, and behaving as it did before this feature:
  - A machine of its own is started and waited for as the call is resolved, so its machine and
    model are admitted before any approval card.
  - A machine shared by `shareWith` goes to the spawn by name, online or not: nothing waits for it
    first.
  - Every `409` from `/hosts/start` is over the total, whatever its `code`.
  - The release pass judges a machine by the workers the ledger reads finished, keeps what it told
    by machine name, and tells a take-back that failed again on the next pass.
  - The orchestrator's prompt says nothing of `sandbox`; the tool's description does.
- **Signed in** (new): the desktop app, over the same `parentPort` door `send_worker` uses. The
  server asks; the app makes the call to the hosted server with the person's sign-in and answers.
  The server never holds a token, and names no owner: the hosted server takes the person from the
  token.

Embedded wins where both could apply (a headless Gram has no desktop app, so in practice they never
meet). With neither, `sandbox` is refused as today, and the refusal now says how to get one:
"sign in to a hosted server that offers worker machines, in Settings → Machines → Hosted servers".

The hosted server says it offers worker machines in its discovery document, with two optional
fields, both or neither, on its own origin like every other address:

```json
{
  "worker_machines_endpoint": "https://gram.example.com/api/worker-machines",
  "worker_machine_connect": "wss://gram.example.com/api/worker-machines/connect"
}
```

and the app asks for one new scope, `machines:workers`, only of a server that names both. A person
signed in before the server offered it is told to sign in again; nothing is asked for silently.

The calls, each `POST` with a DPoP-bound `machines:workers` token, the person taken from it:

| Call         | Body                                      | Answer                                                                                                                 |
| ------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `…/choices`  | `{}`                                      | The provider's choices, as `/hosts/choices` answers them (size, architecture, isolation, environment).                 |
| `…/start`    | `{name, title, orchestrator, choices}`    | 202 `{name}`; 409 over the person's total (the body `/hosts/start` gives); 403/404 off.                                |
| `…/status`   | `{name, turns?}`                          | `{phase, message?, publicKey?, platform?, moveRequested?, moveWhenIdle?}`: the host's public key once it has made one. |
| `…/release`  | `{name, released, reason}`                | As `/hosts/release`.                                                                                                   |
| `…/stop`     | `{name}`                                  | The machine is stopped and reclaimed; used when it never joins.                                                        |
| `…/move`     | `{name, sandboxId, generation, notAfter}` | `{moved: true}`, or `{moved: false, code}`: `superseded`, `expired` or `not_movable`.                                  |
| `…/resize`   | `{name, size, holdMinutes?, reason?}`     | As `/hosts/resize` (`docs/EMBEDDING.md`): hold a larger size for a while, or `size: null` to go back.                  |
| `…/workers`  | `{name, orchestrator?, attach?, detach?}` | As `/hosts/workers`: who is on a machine several workers share. Only of a server that says `sharing`.                  |
| `…/machines` | `{}`                                      | As `/hosts/machines`: the person's worker machines there, with who is on each.                                         |

Which of the person's workspaces there the machine is started under, and so whose limits and
choices apply, is the server's to decide from the sign-in; `…/choices` says which (`workspace:
{id, name}`). With several servers signed in, the first that offers worker machines is asked.

`…/choices` may also list the models the server's machines run, as `models: [{ agent, id,
resolvedId?, label? }]` (`opus` running `claude-opus-…`, say): their model access is the server's.
Before any machine is asked for, `spawn_worker` resolves the worker's model as the spawn will
(the named one, else the charter's default), and refuses a model not on that list, by id or the id
an alias runs, or one through a gateway profile, with the list in its words: "Example's worker
machines don't run claude:opus, so no machine was asked for. They run …". A worker is never started
on another model than it asked for without saying so. A server that lists no models leaves it to
the machine's host, which reports what it runs once it joins, as any joined machine's does; a spawn
refused then, after its machine came, gives the machine back (`…/stop`) rather than leave it
running.

So the sandbox choices (size, architecture, isolation, environment) are the server's, as when
embedded, and the same pick resolution (`resolveWorkerPicks`) and over-total words apply. The
server keeps a 404 for a server that has none of this: the desktop then says the server doesn't
offer worker machines, and the worker isn't spawned.

## 3. How the machine joins: it dials the server, the app dials the server, the server pipes

The desktop is usually behind NAT and listens on nothing public, so the hosted machine can't dial
it. Nor does it join the person's tailnet: that would need a tailnet key on a machine the person
doesn't run. Both sides dial out instead, to the hosted server, which pairs the two connections
and copies frames between them:

```
 hosted machine (gram-host) ──wss──▶  hosted server  ◀──wss── desktop app (main process)
   signed dial for the                 pairs by machine          DPoP-bound machines:workers
   server's origin                     name and owner            token, ?name=worker-…
                                                                    │
                                                                    └─frames over parentPort─▶ desktop Gram server
                                                                       relayed dial, checked as any dial
```

1. The desktop's server picks the machine's name (`worker-` and ten hex, from the orchestrator and
   the spawn's `clientRequestId`, as now) and asks `…/start`.
2. The hosted server starts the machine for the signed-in person. Its `gram-host provision` makes
   the host's key on the machine, for the origin `https://<the hosted server>`; the host's id is
   derived from that key (`hostIdOf`), as for every provisioned host.
3. The desktop's server polls `…/status` until it carries the host's public key, then registers the
   machine **itself**, in its own `machines.json`, as a provisioned host of kind `worker` that came
   through that server (`via: <origin>`). Nothing on the server can register a machine on the
   desktop: the desktop asks for a name, and takes a key only for that name, from the server it
   asked.
4. The app opens `worker_machine_connect?name=<name>` with its token, and the host dials the same
   server. The server pairs the two only when the app's person owns that machine, then sends the
   app the host's signed dial headers as the first frame and copies every frame after it, both
   ways, unchanged.
5. The app passes those headers to its own Gram server over the `parentPort` the server already
   asks it through (`machines.relay.dial`), then each frame both ways (`machines.relay.frame`,
   `machines.relay.end`). The server makes a socket of them and checks the dial exactly as any
   dial: the machine's own signature over the origin it was registered through, a fresh nonce, the
   clock. A machine registered through one server is taken only from that server's relay; one
   joined or provisioned another way is never taken on it.
6. The machine is online. The worker is placed on it by name, as an embedded worker is, and its
   worktree and session run there.

**App tools go over the host's own connection.** A session on a joined machine reaches its
thread's app tools at `<the address it dialled>/host/mcp`; a relayed machine dialled the hosted
server, which can't answer for the desktop. So for a relayed machine the desktop asks its host to
serve `/host/mcp` on the machine's own loopback (`host.appTools.open`, the `app-tools-tunnel`
feature), gives its sessions that address, and answers each call the host carries back over the
connection (`host.appTools.requests`, `host.appTools.answer`) from its own app-tools endpoint, as a
session on the desktop calls it. Those calls are answered on every connection the machine dials in
on, a redial's included, from the moment it comes online, whether or not anything here has asked
for the machine since. The desktop lets a call through only with a token issued for a
thread whose session is on that machine, as it does for a call over the tailnet; the host takes
only a call to its own loopback address with no `Origin` and nothing a proxy adds, and its address
must be `http://127.0.0.1:<port>` for the desktop to use it. The hosted server
relays these calls as host frames and serves no app tools; a relayed machine is never given the
hosted server's address for them, so no thread's token goes there. A host that doesn't name `app-tools-tunnel` (an older
`gram-host`) is refused as soon as it joins, in words that say so, and given back; a session on one
already registered is refused the same way rather than waited on as if the machine were offline.

No HTTP route is added for it: only the app's main process, which started the server, can hand it a
relayed connection. Even so, it can only hand over a dial signed by a key the desktop registered,
for the server that key came through, once. The app reads nothing of the frames but the first,
which must be exactly the host's four dial headers.

If the machine isn't online within five minutes, the desktop asks `…/stop`, forgets the name, and
the spawn fails with "The machine worker-… didn't join within 5 minutes, so it was stopped". No
machine is left running for a spawn that failed. A server that says the machine failed
(`phase: "failed"`), or stopped before its host joined, ends the wait at once with its own words.
One the server says is stopped, which it says of a machine paused before this desktop registered
it, is started again once as below, and waited for.

**No dial wakes a machine there.** A relay's dial only keeps a running, unreleased machine at
work. One the server says is paused (`phase: "stopped"`, stopped while idle) or failed stays so
until this Gram sends `…/start` for its name, which wakes it on its own disk. So the desktop sends
that start itself whenever work here needs the machine:

- **A worker resumed on it, or a message to one,** opens a session there, which waits for the
  machine (`stops.wanting`). Each time an offline relayed machine comes to be wanted, the desktop
  reads its `…/status` and, only if that says stopped or failed, sends `…/start` with `{name}`
  alone (the server keeps what it was started with). A name the server doesn't say is stopped or
  failed is never started, so one it no longer knows is never made afresh.
- **A spawn reusing it** does the same as it waits: started once; failed again after that start,
  the spawn is told at once in the server's words.
- Each wake is the spawn's start: the name's lock, a release taken back first, a `503` asked again
  a few times. Nothing else starts a machine: never a dial, a relay, or a pass. A wake answered
  `404` (its `…/status`, its start, or the take-back of its release) is tried again while the
  machine is wanted and still registered here, as one that met a passing error is: the server
  answers so while the workspace has no backend. A want stops after three `not_found` wakes in a
  row; only the three-pass rule below forgets the machine. A spawn waiting for a machine it asked
  for fails on `not_found` only after three answers in a row (one that got no answer starts the
  count afresh), and otherwise waits to its deadline. A spawn reusing a machine whose release
  take-back is answered `not_found` asks again, a little apart, and gives up on it only after
  three in a row.
- Whether work still wants the machine is read under the name's lock as each start would go, not
  when the wake was queued: once the last session waiting has gone, no start is sent. One already
  sent is left to the server's idle stop.
- A machine still wanted and still offline here is looked at again every five seconds, whatever
  the last look found, until it joins, is no longer wanted, is refused there, is answered
  `not_found` three times in a row, or is forgotten here as gone (`forgetReclaimed`): one up
  there may be stopped while idle before its host dials, and only a start wakes it.
- Only an answered `stopped` or `failed` uses up a wake. A `…/status` with no answer or a `5xx`,
  or a start answered so (a `502` while the machine is still being stopped there), is tried again
  five seconds later, for as long as the machine is wanted.
- A `…/status` answer asked for before this Gram's latest start of that name, or while a start of
  it was on its way, is older than the start, and is taken as saying nothing: it never stops a
  woken machine's relay, and never uses up a wake, which is tried again. A wake a spawn waits on stays within that spawn's five minutes, its start
  and retries included. An answer that
  says the machine is up again carries it once more.

A machine registered here that the server says is stopped or failed isn't relayed while it is
(a failed one is said once in the log): it stays registered, since it may hold an earlier spawn's
work, and a wake or a start of its name relays it again.

A start answered `503` (`busy` or `unavailable`) is asked again after two seconds, then four:
three asks in all across the whole start, plus the one a take-back of a release allows. Still
`503`, it is refused as the server unavailable, never as over the total or gone, and given back as
a start whose outcome isn't known, since a `503` can come back for a call that reached its machines.

A start may wait 90 seconds for its answer (`WORKER_MACHINE_START_WAIT_MS`), against 15 for every
other call: the server may make the machine before it answers, and a large machine, another
processor or an environment of the person's own takes far longer over that. A start that gets no
answer in that time is given back the same way, and the refusal says whether the server confirmed
the stop (nothing of the machine is left running) or is still being asked. A retry with the same
`clientRequestId` asks for the same name, so never for a second machine. A server that answers a
start with `202` as soon as it has taken the name, and makes the machine after, never meets this
wait.

## 4. Who owns and pays for it

The machine is the signed-in person's on the hosted server, started under their account and their
organisation's limits, and counted against the same total as worker machines their hosted
orchestrators ask for. The server's 409 says what is in use, and the orchestrator is told as it is
when embedded. The desktop never names an owner; the server takes it from the token, so the desktop
can't start a machine for anyone else.

On the desktop, the machine is the desktop's, like any joined machine: open to its orchestrators,
never anyone's default, placed on only by `spawn_worker`'s `sandbox`. Its model access is the
hosted server's, as for that server's own worker machines: the desktop never sends it the person's
Claude or Codex sign-in. The existing per-machine sign-in (Settings → Machines) stays the only way a
subscription token reaches a machine, with its own consent.

## 5. Release, an expired sign-in, and a sleeping desktop

- **No card of its own.** A spawn that starts a new machine on the hosted server raises no approval
  card beyond the spawn's usual ones: the person's sign-in with the `machines:workers` scope is the
  consent, and the server's own limits and total bound what it may start.
- **Only once the spawn goes ahead.** The machine is asked for in the tool's handler, after any
  approval card, so a denied or refused spawn starts nothing. One that came for a spawn that is
  then refused, held or interrupted is given back (`…/stop`); a start that got no answer is given
  back too, since the server may have started it. A stop is tried three times; one that never
  succeeds leaves the machine registered here, so the release pass still tells the server, and the
  orchestrator is told it wasn't confirmed.
- **The relays follow the registry.** The desktop's server tells the app the whole list of machines
  to carry (`relays`): at start (`fresh`, so every connection carried for a server that has since
  restarted is dialled again), on every change of its machines (a removal under Settings stops its
  relay), and every minute besides. The app keeps that list even while its sign-in is still being
  restored, and dials each once the sign-in covers it. A machine the server no longer knows
  (`…/status` `404 not_found` three passes in a row, reclaimed after its release) is forgotten,
  so relays never pile up; past 32
  relayed machines a new one is refused with what to remove. A machine set aside (stopped there,
  needed by no thread here) is kept for whatever takes it up again, and a server that keeps
  answering that it is stopped never makes it gone. So once 256 provisioned hosts are registered,
  a new one is registered by forgetting the machines set aside longest, oldest first
  (`makeRoomToRegister`). One that is online, has a start of its name on its way or has anything
  in its stop marks is never forgotten. With none of those to forget, the new one is refused.
- **Revocation.** Signing out, the sign-in ending, or hosted features turning off closes every live
  relay the sign-in no longer covers, at once and in a check every 30 seconds; none dials again
  until it is covered. Each live relay holds a lease besides: every five minutes the app asks the server for a
  `machines:workers` token never handed out before, so a sign-in that expired or was revoked on
  the server ends its relays within that long, whatever token is cached. The server is still
  the one that enforces it: a relay it carries is one it may end itself.
- **A start is owed a stop before it is sent.** Each start of a new machine is written to the stops
  owed first, marked as a start's; it is let go once the machine is registered here or the start
  is clearly refused, and kept while the start is on its way. So a start the server accepted just
  before this Gram stopped is given back at its next start, with the grace a start of unknown
  outcome has, instead of running unregistered until the server reclaims it. Each owing of a
  name carries an attempt id, and a stop settled lets go only of the owing it settled: a retry's
  start owed while an older stop of the name was still being asked stays owed. One owing is kept
  per attempt (name, server and attempt id; one kept before ids is its own), each until it is
  settled, so what is owed is the whole of what may still be there: a retry clearly refused lets
  go of its own alone, a retry sent to another server is owed there too, and one whose start got
  no answer keeps its own grace. A give-back that fails is kept on the owing of its start. A start
  is admitted in one step with its owing, under its name, only while fewer than 256 machines are
  owed a stop; one past that is refused, saying so, and nothing is sent. Every owing is read back
  after a restart, however many there are, and the file has room for them. A start is admitted
  only once its owing is on disk: one that can't be written is refused, and nothing is sent. A
  start stopped before it was admitted sent nothing, so it gives nothing back and owes nothing. A
  `429` from the server is passing: a start is asked again after a wait, and a wake is tried
  again while it is wanted. A start answered `503`, or any other 5xx (a `502` can come from a start
  that failed after its machine was written), stays of unknown outcome, whatever is answered after
  it (over the total, a release whose take-back is answered `404`) and whether or not it is asked
  again, so its owing is kept and it is given back. All of a name's owings go once its machine is
  registered here or confirmed stopped under its name's lock.
- **Stops owed.** A stop the server never confirmed, for a machine never registered here, is kept
  (`worker-machine-stops.json`, beside the machines) and asked again every ten minutes until it is.
  The server's "no such machine" is a 2xx with `stopped: false`, or `404 { code: "not_found" }` on
  three passes in a row: one such 404 is no proof, since the server answers it for every machine
  while it has no backend or the workspace no backend, and any other 404 is a passing error.
  When the start's outcome wasn't known (no answer, or a spawn stopped while it was on its way),
  "no such machine" settles nothing for fifteen minutes, since the start may still make it. A
  start and a stop of one name never overlap here: a give-back keeps the name through every
  attempt of its stop, and half a minute more if any attempt went unanswered, whatever later ones
  were answered, so a retry's start of that name goes out only after it. A give-back is never cut
  short once begun, whoever stops waiting for it. Each stop sent is held besides, in the stops
  owed file, from before it is sent until its own answer comes, or until the time it may still
  act has passed: its send-by, its request, the two minutes and more the hosted server may take
  to act on a stop it took, and half a minute more. Only an answer below 500 lets a hold go: a
  5xx (a `503` included, as the server's own call down may have broken after it went out) is no
  answer here, nor to the app's fence. No start of the name, after a restart
  included, goes out before. A stop whose hold can't be written down isn't sent; it is owed.
  Holds whose time is up are pruned before every write, and nothing is written past what a
  restart reads back; a file grown past that before is still read, its owings kept, and one that
  can't be read at all is set aside beside it, never written over. A hold read back is never
  further off than one stop's whole hold from now, so a clock stepped back since it was written
  keeps no start of its name waiting longer. The hosted server bounds what a stop or a release
  may still do itself (`signed-in-fences.ts`): each stop carries `notAfter`, 175 s after it was
  asked (its send-by, its request and the server's own time to act), which leaves the hold's last
  half-minute for the two clocks to differ, and each release a minute; and both carry the machine
  and run their name was last known to be (`sandboxId`, `generation`, from a start's 202 or a
  status's 200, kept in memory by server, name and sign-in), so one that comes late does nothing
  to a newer start of its name. A fenced call the server held back changed nothing there: a stop
  answered `expired` or `superseded` is neither stopped nor taken as no such machine, so a stop
  owed stays owed, and one `superseded` is asked again with `notAfter` alone, held to the run
  the name is now (under its name's lock no start of this Gram's can have made it). A release
  answered `expired` is asked again at once; one `superseded`, or `applied: false`, is not taken
  as told, its status is read again, and the next pass decides it afresh. A release carries the
  run its name was known to be when it was decided, on every ask: once the name is known as
  another run, nothing more of it is sent, its status is read again, and the next pass decides it
  afresh. After a restart no run is known until a start or a status names one, and each call
  carries `notAfter` alone. A server from before fences ignores them on a stop, and refuses a
  release that carries them (`400`). Such a release is never sent without them, since one
  without could land on a newer run of its name: it stays to be told, and is sent again only
  after twenty minutes, twice that after a second refusal, and so on to an hour. A stop or a
  release answered `expired` is logged, since a clock here behind the server's by more than the
  margin would have every one answered so. The app, which sends every call,
  fences them by name where they leave it (`worker-machine-fence.ts`): a start it has received
  drops any stop of that name still waiting to go out (behind a token renewal, say); a start goes
  out only once no stop of the name is on its way, nor for half a minute after one that got no
  answer; and a stop isn't sent past the `sendBy` this Gram gave it.
- **A machine in use is never given back.** A spawn that fails or is interrupted after its machine
  came gives the machine back only if no open thread is placed on it: not its own worker made
  before the failure, and not another worker sharing it. A name a later start takes, or one registered here since, is that start's: no stop owed for
  an earlier one ever ends its machine.
- **Release across a restart.** The release pass keeps the releases it told, and each one not told
  yet with when it is sent again, in `worker-machine-releases.json` beside the machines, so a
  restart neither sends every release again in a burst nor forgets one owed. It keeps no
  take-back, so after a restart it tells each machine at work that it is working, once, in case
  the server still holds a release from before; a machine just back online is told so at once, and only a verdict that
  its work is over waits for it to settle. A release counts as told only once the server applied
  it (not a 404, nor a 2xx saying it knows no such machine), so one that wasn't is told again. A
  release answered 404 forgets nothing: a `404 not_found` is told again next pass, any other 404
  is asked again at once, as a busy server is.
- **One sign-in's machines are its own.** The app hands this Gram an opaque mark of the sign-in
  it asks under, set once as the person signs in and kept with the sign-in
  (`StoredSignIn.machineMark`). Where the server's token answer names the organisation the grant
  is for, the mark is the server, that organisation and the person, hashed: the same for every
  sign-in as that person there, so signing in again reaches what was made before. Where it
  doesn't, each sign-in has a mark of its own, so a later sign-in leaves what an earlier one made
  alone. When a renewal of that same sign-in first names its organisation, the sign-in takes the
  organisation's mark, and keeps its own as a former mark: this Gram moves the machines and stops
  made under the former mark to the new one, and touches no other sign-in's. It does so for every
  sign-in the app holds, paused or not, whichever one new machines are asked of: the app answers
  `marks` with each one's mark and former marks, which this Gram asks for at start, with each
  relays resync (every minute), and whenever the app says its sign-ins changed
  (`machines.signins`, sent as a renewal gives one a new mark), besides before any source asks
  under one. Each ledger's move is whole or not at all, and asked for again each time, so one that a
  failed write or a restart cut short is finished by the next; until then the app still answers
  what is asked under a sign-in's own former marks, as that sign-in's. One kept from before marks
  were takes its mark from its first renewal; until then nothing is asked for under it. A new
  mark, of its own or its organisation's, is used only once the keychain took it, in the same
  record as the refresh token: one whose write failed is not used, and the next renewal tries
  again, so nothing is made under a mark a restart would lose. Everything made under a sign-in carries its mark: every start, the machine registered
  (`PairedMachine.viaAccount`) and every stop owed. Each call about one carries it, and the app
  sends nothing for a mark that isn't its sign-in's now. A stop owed is let go of, settled or
  skipped only by its own sign-in's answers and registrations: while another sign-in's machine
  has its name, it is neither sent nor let go of. A machine registered under another sign-in is
  frozen for this one: a start of its name (a retry of the same request after signing in again,
  say) is refused in words before anything is sent, no give-back of the name sends a stop, and its
  relay is carried, dialled and leased only under the sign-in it was asked for under, so it is
  never kept awake by another. A name's bring-up is shared only within the sign-in that began
  it: a retry under another is refused while it is under way, never joined. A relay's dial is
  checked against the sign-in again as it opens, after any wait to prepare it. What a server
  offers (its choices and models) is kept a short while for the sign-in it was asked under alone. So signing in there as someone else, or in another organisation,
  neither forgets, reuses nor deletes the first sign-in's machines, nor settles their stops.
  A machine or a stop owed from before marks were kept is never forgotten or settled on a "no such
  machine", which another sign-in may be answering; only a stop answered done settles one.
- **A machine the server no longer knows** is forgotten here only after three passes in a row
  answer its `…/status` `404 { code: "not_found" }`, since the same answer comes while its
  workspace is out of reach for a while. Nothing else forgets a machine a server started.
- **Reusing a machine.** A machine a spawn reuses (one an earlier spawn of the same id left
  registered, or one it shares that is offline) is told it is working (`released: false`) before
  it is waited for: one released once its work was over sleeps until then.
- **A machine still released.** A start answered `409 { code: "released" }` takes the release
  back (`released: false`) and asks once more, never again. A take-back answered
  `404 { code: "not_found" }` (the release is already due for reclaim) refuses that start as a
  reclaimed name, below, and asks nothing more under it; a spawn that reuses a machine and is
  answered so is refused without waiting for it. Neither forgets the machine: that is the
  three-pass rule's. A `503`, or any other 404, is asked again after a wait.
- **A reclaimed name.** A start answered `409 { code: "name_in_use" }` (the name was a machine's
  the server has since reclaimed) is refused once, saying to spawn with another
  `clientRequestId`; it is never asked again, nor read as being over the total.
- **A retry of the same spawn.** A machine registered here before the try (an earlier spawn of the
  same `clientRequestId`) is waited for but never stopped by that try, however long it stays
  offline: it may hold the earlier spawn's work. Only a machine a try started is given back.
  A name's machine is brought up once at a time: a retry that comes while a try is still bringing
  it up (a reconnect, a tool call tried again) joins that bring-up rather than starting, waiting
  and giving back on its own, even once the machine is online while that try still places its
  worker. Once a try has decided to give the machine back, no try joins its bring-up: one that
  comes meanwhile waits until the give-back is over, then joins it if it was kept, or brings one
  up afresh once it is gone. So does a worker placed on that machine by `shareWith` or by
  `machine`: it holds the bring-up while one is under way, and is refused if a give-back took the
  machine. So it is while a bring-up no try holds any more is stopped and gives
  its machine back, until its stop is answered. The bring-up outlives the try that began it, and is stopped, giving
  back what it started, only once no try holds it. After it came, a try whose spawn fails gives it
  back only when no other try holds it and no thread is placed on it.
- **A lost workspace role.** Every call about a machine whose workspace the person no longer has
  a role in is answered `404 { code: "not_found" }`, and its relay's handshake is refused: read
  as the machine gone wherever a call is made for it, and forgotten by the pass above.
- **A nonce for each dial.** A WebSocket's handshake can't answer a DPoP nonce challenge the app
  can read, so before each dial of a relay the app makes one call to the server's worker-machine
  endpoint, which takes the challenge and keeps the nonce, and signs the dial with it.
- **A call hung up on.** A session on the machine that gives up on an app-tool call (its
  connection closed) has the host say so over the connection, and the desktop stops answering it,
  as it does a session that hangs up on its own endpoint.
- **Held briefs.** A worker on a machine from a hosted server isn't held: its machine would be
  stopped, or released once its other work is over, before the brief ran. A spawn that would be is
  refused with when to spawn again; its brief is let go first, then a machine started for it given
  back (a shared one stays), whatever interrupts them. An embedder's machines are kept by their
  provider, so a brief held there (by a limit or the spawn breaker) stays held, as before.

- **Release** is `worker-machine-release.ts`'s pass, run against whichever provider there is: a
  worker machine with no worker left at work is told released (`…/release`), and told again,
  `released: false`, if one is at work there again. The server pauses and reclaims it as it does
  its own. An archived worker is no longer at work once nothing goes on in its session and no
  run is watched for it. A pass sends its releases one at a time, a second apart, take-backs
  first. A release not told (no answer, a 404, `applied: false`) is sent again after two minutes,
  twice that after each miss more, to an hour. A `429` ends the pass, and no release goes out for
  two minutes, twice that after each `429` more, to half an hour. The server offers no list of a
  person's machines, so only the machines registered here are released.
- **The machine provider asks to move the machine** to new compute, as before its compute is taken
  away (`moveRequested` in `…/status`, a time). Once a minute, this Gram asks each running worker
  machine's status (`signed-in-moves.ts`). For one asked to move, it readies the machine to stop,
  forced, as any stop is (each thread's work kept at its remote, its idle sessions put to rest),
  and then asks `…/move`, fenced to the run the status named, as a stop is. The provider stops that
  run and starts the next on the same disk elsewhere. The turns the stop cuts off wait for the
  machine, showing that it is moving, and carry on once it is back (see
  [When its machine is replaced](../MACHINES.md#when-its-machine-is-replaced)), and this Gram
  resumes the machine as it does any relayed one owed a resume. A move refused (`moved: false`,
  `superseded`, `expired`, a provider's `not_found`, or another 4xx) takes the stop back, so the
  machine works on where it is, and that run is settled. A move the provider can't do now (a 503,
  a 429, a 404 that isn't its own answer) takes the stop back too and is asked again at the next
  look. A planned move (`moveWhenIdle: true` beside `moveRequested`) waits for the machine to be
  idle: while a turn runs there it is not readied, and then it is readied unforced, so the machine
  itself says it is idle and takes no new work, or nothing changes and it is asked again at the
  next look; a wait is never counted as a try. Each status tells the provider the machine's turns
  (`turns: {running, idleSince?}`, `idleSince` in epoch ms): `running` while any thread on it is in
  a turn (waiting on a question too), compacting, with subagents or background tasks running, or
  with a message queued, and otherwise since when none has been (`machine-turns.ts`), never before
  this Gram began to watch. A provider that doesn't know the field ignores it, and one that says no
  `moveWhenIdle` is moved now, as before. One with no answer keeps the stop, since it may have gone
  through; the app reports other
  5xx answers and a 401 as no answer, so they do the same. Neither is tried past three looks a run
  (counted in memory, so a restart of the app starts the count again): the stop is then taken back
  for good, so a request that can't be met never holds the machine's threads off work for long.
  Work a forced stop couldn't keep at its remote is
  logged, and the move goes on: the disk comes back with it. Up to four machines are readied at
  once. The app fences a move as a stop: a start of the name waits for it.
- **The app quits or the desktop sleeps.** The relay closes; the machine shows offline, as a joined
  machine whose network went. The host dials the server again by itself (`dialForever`), and the
  app dials the relay again for every relayed machine still registered when it starts or wakes, so
  the two meet again. A session whose machine is gone past the usual grace is ended as for any
  joined machine.
- **The sign-in expires or the person signs out.** New spawns with `sandbox` are refused with
  "sign in to <server> again". Relays can't be dialled again; the machine stays offline here. The
  server's own idle reclaim takes it back, as it does a hosted orchestrator's machine nobody
  released. Nothing is kept on the desktop that could start or reach a machine without a sign-in.
- **The desktop's Gram server restarts.** The machines are in `machines.json`; it asks the app to
  relay each again.

## 6. Trust boundaries

**The hosted machine gets no more than a joined machine.** It is a provisioned host speaking the
ordinary host protocol: what the desktop sends it is what it sends any joined machine for a worker
placed there (the worktree, the session, the thread's app tools over the host connection). It is
placed on only by name, by an orchestrator's `sandbox`, and is never a default. It gets no
subscription token. The hosted server relays its connection and so sees the traffic, but it runs the
machine and so sees everything on it already: relaying adds nothing it couldn't see. A server that
impersonates the host is a malicious host, which the desktop already treats a joined machine as
able to be.

**The desktop gets no more than the person may do on the server.** Every call is the person's,
with a token narrowed to `machines:workers` and bound to the device key, and the server checks each
one: whether worker machines are on for them, their total, which choices they may pick, and that a
relay is opened only by the machine's owner. The desktop names no owner and can't reach another
person's machine.

**The desktop's server holds no credential.** It asks the app, which holds the sign-in as for every
other hosted call. No new long-lived credential is written: the refresh token is the existing one
in the keychain, with one more scope; the machine's public key in `machines.json` is not a secret.
Tokens and dial headers are never logged.

**Untrusted text stays text.** What the server answers (choice labels, refusals, status messages)
is cut to length and shown as data, as the embedded provider's answers are. The app passes on only
the fields each answer is read for, so a token a server echoes never leaves the app, and logs keep
statuses, never a server's words. The server's name reaches the orchestrator's prompt as one plain
line of at most 60 characters.

**A model is never swapped.** A worker on a machine from a hosted server runs the model it was given
or none: a named model the machine doesn't run is refused, not replaced with another the roster
has, and a pin on one model's own id (`claude-opus-5-5`) is refused where the machine's alias of
the model to launch runs another. An embedder's machines keep their roster fallback.

## 7. What a server needs

A server that wants this offers the two discovery fields, the `machines:workers` scope, the five
calls and the relay, and starts the machine's `gram-host` provisioned for its own origin
(`gram-host provision --origin https://<server>`), so the host dials `wss://<server>/host/connect`,
where the server takes the host's side of the relay. Its own rules for worker machines (whether
the organisation allows them, the person's total) apply as for its hosted orchestrators; a rule
that only makes sense there, such as needing the person's own hosted machine running, is the
server's to relax for a desktop's ask or not. Until it does, the desktop refuses `sandbox` with the server's name and
"doesn't offer worker machines". Nothing on the desktop depends on how the server runs machines.

## 8. Where it is built

| Piece                                     | Where                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| Discovery fields, the scope, the calls    | `contracts/src/device.ts`, `shell/modules/device/hosted.ts`               |
| The app's answers and the relay           | `shell/modules/device/serve-machines.ts`, wired in `apps/desktop`         |
| The server's door, the provider, the dial | `server/src/embedding/signed-in-workers.ts`                               |
| One provider shape for both sources       | `server/src/embedding/worker-machines.ts` (`WorkerMachineSource`)         |
| A relayed host                            | `PairedMachine.via`, `DialRoute` `relayed` (`host/paired-machines.ts`)    |
| Release                                   | `embedding/worker-machine-release.ts` (`releaseTeller`)                   |
| The orchestrator's prompt                 | One line on `sandbox`, only where a hosted server offers it (`prompt.ts`) |

## 9. Tests

- Signed in, `sandbox: {own: true}`: the machine is asked for, registered from its status, its
  relayed dial is taken, and the worker is placed on it.
- Not signed in: today's refusal, naming the sign-in.
- A machine that never joins: the spawn fails with the timeout's words, and `…/stop` is called.
- Release: a finished worker's machine is told released through the signed-in provider.

All with a fake app and a fake server; none starts a real machine.
