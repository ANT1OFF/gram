# Waking a stopped server to compact

[Up: idle compaction](../AGENTS_AND_FEATURES.md#idle-compaction)

A long-lived orchestrator's conversation sits in the provider's prompt cache for an hour after
its last request. Compacting it before then costs a read of the cached context and a summary;
after it, the next message writes the whole context into the cache again. A hosted server may be
stopped while it waits, so its own timer never fires. This note is what Gram had, what it lacked,
and the smallest change that closes the gap.

## What there was

- **Idle compaction** (`orchestration/idle-compact.ts`). On a Claude thread with at least 150K
  tokens of context whose last turn wrote only one-hour cache entries, `/compact` is sent 55
  minutes after the last request's input (and at least 10 minutes after the turn ended), unless
  something holds it. It is on by default for orchestrators, and for workers while they wait on
  a wake or monitor; the workspace settings turn it off or leave workers out. The signal is idle time from the last request, the context's size and the
  cache lifetime the writes asked for, all read from the turn's stored usage
  (`UsageSummary.contextTokens`, `cacheWrites`, `lastRequestAt`).
- **Its timer lived in the server process only.** A stopped server, or a restarted one, lost the
  plan: nothing re-planned it from the store.
- **Before an idle stop** (`POST /embed/v1/idle-stop`) a deployment that asks first gets what is
  waiting sent at once. One that something held (a draft, an open question, a pause) stayed held,
  and nothing came back for it. A stop that doesn't ask (a new version rolled out, a lost
  machine, an operator) compacted nothing.
- **Outside the machine** the event sink's `usage` event carried a turn's token counts and cost,
  never the context's size or when the cache expires.
- **An outside scheduler** (`GRAM_SCHEDULER_URL`) already starts a stopped server for wakes,
  snoozes and routines, from a key and a time Gram registers.

## The change

**Who wakes.** The outside scheduler, unchanged. A waiting compaction is registered with it as
`idle-compact:<threadId>` at its time, and taken back when a turn starts, when it is sent or
dropped, and when the thread's next plan replaces it. When the time comes the scheduler starts the
server if it must and calls `timers/fire`, as for any wake.

**A start plans again.** At boot the compactor plans each workspace thread's compaction from its
last stored turn, as that turn's end would have. One that fell due while the server was stopped
goes at once; one whose deadline passed plans nothing. A last turn that was itself an idle
compaction (its message carries the `data-idle-compact` part) plans nothing either, so a server
started again after compacting doesn't compact twice. This also covers a server restarted for a
new version, whose plans were lost before.

**What leaves the machine.** Counts and times on the existing `usage` sink event: `contextTokens`
and `contextWindow` on every reading, and `cacheExpiresAt` (epoch ms) on a turn's last reading,
which the server now also publishes when the turn ends. The scheduler hears only the key and the
time. No thread text goes out.

## When a wake pays

The cost model is in input-token equivalents at the provider's ratios to the uncached input price
for a one-hour cache: reads 0.1× (Opus 5.5 charges 0.05×; 0.1× is the conservative case), writes
2×, output 5×. At Opus 5.5's prices ($4 per million input tokens, $8 for one-hour cache writes,
$0.20 for cache reads, $20 for output):

- Compacting a context of `C` tokens costs `0.1·C + 2·2,000 + 5·12,000 = 0.1·C + 64,000`: reading
  it, the request, and a 12K-token summary.
- It saves `0.97 · 2 · (C − 50,000)` on the next message: writing a 50K context into a cold cache
  instead of `C`. 0.97 is the share of idle periods over 45 minutes that ended with another turn,
  measured 14–20 October 2026.
- The net is `1.84·C − 161,000`: 115K at the 150K floor ($0.46 on Opus 5.5, $0.23 at Sonnet 5.5's
  $2 per million), 575K at 400K ($2.30 on Opus 5.5).

Waking a stopped server costs machine time, not tokens: a cold start (one to two minutes), the
compaction (one to three), then its idle time until the deployment stops it again. One
deployment stops a server after 30 idle minutes, so a wake is about 35 minutes. A hosted server
there asks for half a CPU and about 1.5 GiB, about $0.03 an hour at public on-demand cloud prices,
so a wake costs about $0.02. Allowing $0.05, at the cheaper $2-per-million input price, a wake is
25,000 input-token equivalents (`IDLE_COMPACT_WAKE_COST`).

**The rule:** a waiting compaction is registered for a wake when its net saving is at least the
wake's cost (`idleCompactPaysForWake`). That holds from about 101K tokens of context. Since Gram
plans compactions only from 150K, every one it plans pays for a wake: 4.6 times over at the
floor at Sonnet prices, 9 times on Opus. Lowering the floor below 101K would keep the local timer
and drop the wake.

**And one exception:** a compaction that is held when the server is asked to stop keeps only its
local timer. Whatever clears a hold (an answer, an unpause, a person back at the thread) starts the
server anyway, so a wake would find it still held and spend 35 minutes for nothing.

What this leaves out:

- On a subscription, tokens count against the plan's limits rather than costing dollars. The
  saving is real in limits, and the machine is the deployment's cost.
- A Haiku-priced orchestrator ($0.10 per million) would make a wake worth 500K tokens, more than
  most compactions save. Orchestrators run on Opus or Sonnet, so this isn't priced per model.
- The deployment's idle time is its own. A server woken only to compact could stop sooner than
  its usual idle time, but that is the deployment's decision, and the change doesn't ask for it.

## On a desktop

A desktop app that is closed runs no server, and no scheduler can start one. Nothing can compact
there, and the next message pays for the cold cache. The rest still helps: an app restarted
within the hour now compacts at the plan's time instead of forgetting it, and a computer that
slept past the deadline drops the compaction at send rather than reading an expired cache.
