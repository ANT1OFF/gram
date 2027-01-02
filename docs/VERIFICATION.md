# Testing and verification

[Up: development](DEVELOPMENT.md) · [Contributing](../CONTRIBUTING.md)

Select checks to resolve the changed risk. Preserve complete application and
release gates; avoid repeating passing broad suites without a new change, failure
or unresolved concern. This guide owns check selection and commands.

## What earns a test

A test costs every run of CI, every reader, and every intended change that has to edit it. Write one
when it guards behaviour that could plausibly break and that someone would mind: a state machine, a
parser, a refusal, a race, a recovery, a contract another part depends on, a bug that already
happened once.

Always test, and never delete to save time:

- security, auth and scope checks; policy and approval decisions; what a model may and may not do
- credential isolation and egress; untrusted input reaching a prompt (fencing, escaping)
- migrations, row-level security, and anything that can lose or corrupt data
- the API and MCP contract other code or embedders depend on; the merge and release paths
- a regression test that names the bug it pins

Don't write, and delete when you meet one:

- **Wording checks.** A test that a prompt, skill, doc, tool description or UI label contains a
  phrase fails exactly when someone edits it on purpose. Test the logic that builds the text (a
  section appears or not, data is filled in and escaped, a cap holds), not the sentence. Whether a
  prompt makes a model behave is an eval's job, not a unit test's.
- **Copy and markup pins.** Exact sentences, class names, DOM shape, uncompared screenshots,
  snapshots of copy. Assert the state, role, value or data attribute the behaviour depends on.
- **Tests that cannot fail.** Restating a constant table, checking that two values built to differ
  differ, `.catch`-ing the error you meant to require, an `expect([...]).toContain` that accepts
  either outcome.
- **Mirrors.** Mocking the unit under test, asserting call order or call counts of internals, or a
  fake that makes the decision being asserted.
- **Duplicates.** The same behaviour at two layers (keep the cheaper one that still catches the
  break), or many cases on one path with trivially different inputs (keep the boundaries, as one
  `it.each`).

Keep it cheap:

- No real sleeps. Use the test clock, fake timers, or wait on the signal itself; `gram/no-sleep`
  holds this and names the alternatives.
- Expensive setup once per file (a started system, a server, a repo, a rendered chart), not once per
  case.
- Push a check to the cheapest layer that catches it: a unit or component test before an integration
  test, an integration test before a browser journey. A browser journey earns its place by a real
  flow across screens, not by checking one component.
- A slow test that guards something critical stays; make it faster, don't drop it.

When you review a test, ask: what bug would make this fail, and would anyone else notice it first?
If the answer is "someone changed the wording" or "nothing", it shouldn't be there.

## Task verification matrix

Find neighboring tests with `rg --files <changed-area>` and narrow an existing
Vitest file using `-t 'regression name'` when useful. Run, read the result, fix the
demonstrated cause and rerun affected checks. Expand scope when consumers or
integration risks changed; do not weaken a failing assertion to obtain green.

| Task                   | Run and inspect                                                                                                                                                   | Completion evidence                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Docs/instructions      | `bun run check:scaffold`, `bun run fmt:check`, `bun run check:docs`; compare claims to linked source                                                              | Local links/anchors/scripts resolve; instructions retain boundaries; no full local app rerun for prose alone          |
| TS runtime/contracts   | `bun run test <changed-or-consumer.test.ts>`, `bun run check:static`, scaffold                                                                                    | Actual changed consumers pass with types/static checks; complete integration uses `bun run check`                     |
| UI                     | Relevant `bun run --filter @gram/web e2e <spec> --workers=1`; mock/server setup below; add smoke for integration risk                                             | Inspect actual screenshots/traces against expected visible state and saved/request behavior, then correct differences |
| Agent adapters/helpers | Existing `subscription-protocol.test.ts`, `speed-protocol.test.ts`, helper/consent/cancel/resume files under agents/server, run with `bun run test <file>`        | Synthetic child policy and observable behavior pass with explicit auth state; no live account probe implied           |
| Native/release         | Package inspection, native loading and isolated fake-agent smoke per [development](DEVELOPMENT.md#packaging-and-dependency-notices) and [releasing](RELEASING.md) | Actual target artifact and downloaded uploaded assets validate; source review alone is insufficient                   |

For UI screenshot review, `bun run --filter @gram/web pr:shots --help` lists the shots and the
`tour`, `flows` and `tasks` sets ([pr-shots.mjs](../apps/web/scripts/pr-shots.mjs)); a Playwright
spec writes its review screenshots only with `GRAM_E2E_SHOTS` set. View the image.
A generated screenshot without inspection is not visual verification. Trivial
prose does not require screenshots. Detailed native/provider opt-ins belong in
[protocol, native and live checks](#protocol-native-and-live-checks) and formal release steps in
[releasing](RELEASING.md).

### UI rating tour

`pr:shots --set tour` captures the main surfaces over the realistic mock with an ordered `tour.md`
index ([tour.ts](../apps/web/pr-shots/tour.ts)); `--set flows` captures common interaction paths and
`--set tasks` drives measured rubric tasks ([tasks.ts](../apps/web/pr-shots/tasks.ts)). Read the
index in order and inspect every frame for loading states or missing content, and every task's
start and final frames and recording before giving the evidence to raters. These are synthetic UI
scenarios: they qualify browser UI paths, not native or live-provider behaviour, and task times
measure automation, not human speed or provider latency. Do not commit the images or recordings;
attach selected frames to a PR body using relative Markdown image links and, from the output
directory:

```sh
gh pr edit <pr> --body-file <body.md> --attach ./02-orchestrator-dark.png --attach ./03-board-light.png </dev/null
```

### Reaching a feature by name

`bun run drive <feature>` reaches a feature of the mock UI the way its `ui` block in
`docs/features.json` says and keeps its accessibility tree (read it before any picture), a
screenshot and the page's errors; `bun run drive --help` has the flags. `tools/feature-map/check.mjs`
and `apps/web/e2e/feature-map.spec.ts` fail when a `ui` block no longer matches the app.

For live clicking, run `bun run dev:preview` (see [isolated preview](#isolated-ui-preview)), or run
`bun run dev:mock` and open its URL in Gram's right panel → Preview. Both use the mock API without a
backend or agent CLI. `window.gramMock` ([mock.ts](../apps/web/src/api/mock.ts)) seeds further
scenarios; mock workspaces live in memory, so navigate by clicking after seeding, since a reload
drops them.

## Local checks

The root `package.json` scripts name the checks, and
[run.mjs](../tools/check/run.mjs)'s header says what `check`, `check:affected` and `check:cancel`
run. Gram's own [verify recipe](AGENTS_AND_FEATURES.md#verify-recipes), `.gram/verify.json`, names
checks as drivers an agent runs with `verify`. `bun run check` stays the merge gate.

The docs checker covers tracked/staged files; stage new docs before checking.
Use `node tools/check-docs.mjs --self-test` when changing its parser/check policy.
The scaffold checkers' known identifier and credential signatures are not a confidentiality
review or a security audit.

Run scaffold for every change and affected checks during iteration. Prose-only
changes need formatting, link/command validation and source readback; a full local
application rerun adds no qualification of prose. Actual automatic required CI
still runs unchanged. Broad integrations require complete application/bundle
qualification. `build:bundles` is a lower-level step for source already typechecked,
not a way to bypass types. Run from the physical checkout directory.

Stop a check with Ctrl-C or `bun run check:cancel` from its own
checkout, never with a `pkill -f` pattern, which also kills other worktrees' runs. `killall`
and `kill` on `pgrep` matches are out too; kill only the exact PIDs your own command started.

## Browser checks

Install Chromium/system libraries as in [development](DEVELOPMENT.md#browser-and-native-prerequisites).
From the root:

```sh
bun run e2e:smoke
bun run --filter @gram/web e2e <affected.spec.ts> --workers=1
bun run --filter @gram/web e2e
bun run e2e:real
```

`GRAM_REAL_E2E_SKIP_BUILD=1` is only
appropriate with verified bundles from the same unchanged source; fresh CI keeps
the default. Source:
[mock configuration](../apps/web/playwright.config.ts),
[owned mock server](../apps/web/scripts/e2e-server.mjs),
[real-server setup](../apps/web/e2e-real/global-setup.ts),
[embeddable package](EMBEDDED_WEB_APP.md#checking-it); CI's shards are under [CI](#ci).

### Property-based UI tests

A scripted spec checks the sequence someone wrote down; a property-based one has
[fast-check](https://fast-check.dev/) make random sequences of what a person does, runs each on a
fresh mock, and checks a model after every step. It earns its place by what only the page can get
wrong: views that read one list and must agree, controls enabled exactly when they act, no
`undefined` on screen, nothing thrown. Rules below the page (a store, a reducer, a derived list)
belong in a unit test.

[`needs-you-properties.spec.ts`](../apps/web/e2e/needs-you-properties.spec.ts) is the first; its
header says what it holds and how to replay a failure or try more sequences, which is worth doing
when changing what needs you. It explores only the steps it lists and can replay them, so it can
gate a pull request.

### Isolated UI preview

`bun run dev:preview` opens an owned browser on the mock UI with fresh storage, and
`--capture` takes a headless screenshot and exits; `bun run dev:preview --help` lists its flags.
Inspect `initial.png`/`final.png`, relevant `browser.jsonl` errors and
`preview.json`'s account/result/cleanup before claiming the expected UI state.
Preview success qualifies browser mocks, not provider
entitlement, backend persistence or Electron/native acceptance.

For readiness-dependent Git services, use the existing
[fixed Tools fixture](../packages/server/src/git/test-tools.ts) with explicit
Git/Claude presence and GitHub `ready`, `signed-out` or `missing`, which tests inject in
place of `ToolsLive`. Run consumer tests with the relevant state rather than inheriting host
login.

### Performance specs

The `perf-*.spec.ts` specs in `apps/web/e2e` (mock API) and `apps/web/e2e-real` (real server)
measure cold views, transcripts, idle traffic and switching on synthetic workloads. They skip
unless the opt-in variable named in each spec's header is set, and write their results to a
temporary file. Their numbers belong to the machine and load they ran on; put them in the pull
request, not the docs.

`apps/web/e2e-real/perf-headline.spec.ts` is the short list to compare before and after a change;
its header has the opt-in, and `tools/perf/headline-chart.mjs` turns two runs into a table and a
chart. Run both sides on the same idle machine.

#### Data a thread sends

`packages/server/src/rpc/handlers/deferred-output.test.ts` fails when a running command or a page of
history sends a client more than its budget. It counts bytes of JSON on synthetic threads, so it
gives the same answer on any machine. A client that sets `deferOutputs` gets long command, file,
search and page output only when it asks (`thread.toolOutputs`, `thread.watchToolOutput`); one that
doesn't gets everything, as before. Raise a budget only in the pull request that means the growth.

`apps/web/e2e-real/command-output.spec.ts` checks the same in a browser, across a reload and with
find. Its header says how to run it with another version's web build or server.

The web build fails when a chunk or route grows past its budget in `apps/web/bundle-budgets.json`;
raise a budget in the pull request that means the growth. The server's
[prompt budget](AGENTS_AND_FEATURES.md#prompt-budget) caps what each role loads.

## Protocol, native and live checks

Synthetic child-CLI tests exercise actual Claude/Codex adapters, approval/cancel,
reconnect/resume and protocol ordering without provider credentials or inference.
Fake protocol success proves adapter behavior, not subscription entitlement.
Native package inspection/smoke verifies the actual bundle separately from browser
or unit tests. Real provider turns, gateway requests, microphone/model downloads,
installation and production restart require their own authorization; leave the
provider and gateway live opt-ins unset in normal development/CI. CI's one live run is
[sherpa-onnx-linux.yml](../.github/workflows/sherpa-onnx-linux.yml)'s speech test on pinned,
checksummed model files, with no account. Isolate packaged GUI checks as described in
[development](DEVELOPMENT.md#isolated-packaged-gui); follow [releasing](RELEASING.md) for
release artifacts.

### Synthetic subscription protocols

`packages/agents/src/subscription-protocol.test.ts` starts synthetic child CLIs, the invented
executable protocols under `packages/agents/fixtures/subscriptions/`, through the real Claude and
Codex hosts. They never use account credentials, contact providers or substitute Gram's echo agent,
and establish adapter behavior, not subscription access. They run on Linux/macOS; Windows
executable/shim behavior needs separate native checks.

```sh
bun run test packages/agents/src/subscription-protocol.test.ts
```

### Preview web session

`apps/desktop/scripts/verify-web-preview.mjs` runs the installed pinned Electron in an owned
temporary profile with no outside network; [its fixture](../apps/desktop/scripts/fixtures/web-preview.mjs)
says what it checks. It proves the session rules, not a real site's behaviour.

```sh
node apps/desktop/scripts/verify-web-preview.mjs /tmp/new-evidence-directory
```

### WebRTC guard

`apps/desktop/scripts/verify-webrtc-guard.mjs` runs the installed pinned Electron in an owned
temporary profile with no outside network; [its fixture](../apps/desktop/scripts/fixtures/webrtc-guard.mjs)
says what it checks. On Linux it needs a display.

```sh
node apps/desktop/scripts/verify-webrtc-guard.mjs /tmp/new-evidence-directory
```

### Pinned pages session

`apps/desktop/scripts/verify-pinned-pages.mjs` runs the installed pinned Electron in an owned
temporary profile with no outside network; [its fixture](../apps/desktop/scripts/fixtures/pinned-pages.mjs)
says what it checks. On Linux it needs a display.

```sh
node apps/desktop/scripts/verify-pinned-pages.mjs /tmp/new-evidence-directory
```

### Live subscription probes

With explicit authorization, each selected adapter makes two tiny turns through the
desktop's existing CLI login in a temporary Git repository, checking discovery, streaming
and resume. Probes deny approval requests and ask for no tools. Standard probes use the
CLI's configured connectors; `GRAM_LIVE_CONFINED=1` requires every external MCP server
to be disabled and fails closed if one remains on. Credentials are never copied into a
temporary home; the CLI may retain its own synthetic session history.

```sh
GRAM_LIVE_SUBSCRIPTIONS=claude,codex bun run test packages/agents/src/subscription.live.test.ts
GRAM_LIVE_SUBSCRIPTIONS=codex GRAM_LIVE_CONFINED=1 bun run test packages/agents/src/subscription.live.test.ts
# Separate authorization: one built-in search turn; inherits explicit CLI search policy.
GRAM_LIVE_CODEX_WEB_SEARCH=1 bun run test packages/agents/src/subscription.live.test.ts
```

OpenCode's adapter has a live test of its own. It needs no sign-in: a scripted model and MCP server
on this machine answer a real OpenCode CLI, in a home of the test's own.

```sh
GRAM_LIVE_OPENCODE=1 GRAM_LIVE_OPENCODE_BIN="$(command -v opencode)" bun run test packages/agents/src/opencode/live.test.ts
```

Record the CLI's actual version with results. Resolve expired logins, entitlement and upstream
failures locally; never send credentials to chat. A model listing, login or successful reply does not
establish Pro/Max or ChatGPT plan tier.

### Manual provider and dictation checks

Choose checks relevant to the change, separately for Claude and Codex in a disposable
repository, with authorization for each live service or device action:

- Sign in in your terminal (`claude /login` or `codex login`), re-check in Gram without a
  gateway, verify discovery/defaults and run a short turn on another native model. Visiting
  Settings must not save an unset model default. A stale Claude login must require
  `/login`, without a retry loop.
- Require approval for a benign local command in CLI settings. Approve once and reject
  another request; execution must follow approval, and rejection must resolve the card
  without execution. Cancel during streaming and while awaiting approval; a late click
  must do nothing and a new turn must start normally. Retry a refused turn after changing
  permission mode or leaving plan mode; the change must apply to the retry.
- Use a unique synthetic conversation marker, restart Gram and verify resume remembers
  it. Reopen after child-CLI exit and check stored session identity and missing-transcript
  errors. In a Git worktree, open/fork a thread, edit a synthetic file and inspect the diff;
  check its working directory, writable roots, branch and conversation.
- Check connector restrictions with your CLI config. An excluded MCP server still enabled
  must refuse startup. Confined Codex threads disable plugins and ChatGPT apps as well as
  individual MCP servers; app policy alone does not stop the apps server. Built-in search
  keeps the configured policy, with no always-on override. User config stays unchanged.
  Never disable a confinement guard to get a pass.
- For a gateway, select it explicitly and grant helper context consent only to that
  endpoint. Remove its key and verify launch refuses; switching to a local subscription
  must use the CLI's own login.
- Enable local dictation through download/license consent. Check macOS microphone
  permission (on Linux, capture from the sound server's default input, with no permission
  prompt), English transcription, cancellation and draft-only insertion. With Keep
  microphone ready on, check the indicator stays lit, then goes out 2 minutes after the last
  focus or dictation, and at once when it's turned off. Record any
  human action still needed. A synthetic 16 kHz mono PCM WAV with recorded source and
  transcript can check the packaged recognizer, but proves neither microphone capture
  nor general recognition accuracy. Never upload test audio. For Accurate mode, check that
  each pause replaces the live words with punctuated text and that a pause with no speech
  adds nothing; `apps/desktop/src/speech.live.test.ts` runs the same pass on a WAV with
  `GRAM_LIVE_SPEECH_ACCURATE` (an unpacked Parakeet export) and `GRAM_LIVE_SPEECH_VAD`.

Record commands, CLI versions, results and untested limits in the PR. These checks do not
prove future CLI compatibility, native writer closure across independent processes or
exhaustive security; the [Codex ownership contract](AGENTS_AND_FEATURES.md#codex-ownership-and-reopening)
and [updater limits](UPDATES.md#limits) describe their own boundaries.

## Results and CI

Put the exact commands, results and untested boundaries of a change in its pull request.
Preserve failed-before regressions and honest old-head results; a focused repair is not an
all-green combined run. Keep permission/consent, credential isolation, confinement refusal and
signing/pin assertions meaningful. Never remove an assertion simply to obtain a pass.

### Vitest workers

Run the same file and project filters from the repository root. For example,
`bun run test --project=server` covers both kinds of server worker. The split in
[the project helper](../tools/check/node-units.mjs) keeps DOM tests and files that mock
modules or change the process in their own workers. Selected Node files reuse a worker,
with a fresh workspace module graph and new fixture cleanup hooks for each file. Native
dependencies stay loaded. If a helper changes native state, put its caller in the isolated
group and verify the affected files together as well as alone.

In CI, server fixtures can copy a closed, migrated SQLite image produced by a worker in
the same check. Each store keeps its own file and connection. Restart tests reopen their
own files and migration tests still build their own schemas. The image expires with the
check report.

### CI

[check.yml](../.github/workflows/check.yml) classifies each pull request by its diff against the
actual base and runs only the lanes it can affect: prose gets a docs job, and everything else
`check static` and whichever of the `tests`, `macos`, `package` and `e2e` lanes its paths reach.
check.yml's header says when every lane runs, [ci-policy.ts](../packages/git/src/ci-policy.ts) maps
paths to lanes, and [ci-lanes.test.mjs](../tools/check/ci-lanes.test.mjs) keeps that map true to the
workspace graph. [.gram/merge-ci.json](../.gram/merge-ci.json) declares the jobs to Gram's merge
gate. A selected job must succeed. Qualification checks that every unselected job was skipped.

For regular source additions or edits in selected workspaces and standalone browser specs,
the classifier compares the
event merge to its first parent. Linux and macOS shards run the affected Vitest projects,
including transitive workspace consumers, explicit readers and tool audits. Changes to
dependencies, shared contracts, sensitive paths, CI, removed files or unknown inputs keep all
projects. Release, scheduled and manual runs always keep all projects. Set the repository
variable `GRAM_PR_PROJECTS` to `off` to restore full project selection on every PR.

For ordinary source PRs with a browser lane, the first browser job checks helper consent, approvals,
folder access, gateway opt-in and subscription credentials. Each case must pass on its first attempt.
The other seven slots are skipped. The eight job names stay stable for the merge gate. Release
qualification, manual runs and changes to the browser harness keep all eight shards and the
embedded app check. Full browser shards and the embedded app trace the existing first retry.
This avoids recording a trace for every passing test. The focused job has no retry, so it keeps
the trace from the failing attempt. Local tracing defaults stay the same.

On an ordinary PR, the base policy can also enable `targetedHeavy`. The classifier checks
that the diff against the branch and the actual merge agree. For portable edits to one to six standalone
walkthroughs the first job runs them alongside the five critical files and checks that each
file was discovered. Editing a critical spec, a shared browser fixture or the harness keeps
all shards. The complete browser inventory and embedded app still run daily.

For portable application paths listed in `ci-policy.ts`, static bundle builds, Linux tests and
the selected browser checks run on the PR. Installer checks wait for the daily run. Only the explicitly listed server budget and helper files can also omit duplicate macOS
tests. Keep the platform-input audit in sync with that list.
Desktop, native, sensitive, dependency and unknown changes retain their original lanes.
Deletions or renames restore normal selection. The merge verifier independently evaluates
the base policy. Set `GRAM_PR_HEAVY=off` to restore the previous PR lane selection.

At 01:17 UTC daily, Application checks runs every lane on the default branch. This includes
Linux and macOS Vitest without automatic file retries, bundle and package checks, all eight
browser shards and the embedded app. A partial selection fails qualification. Scheduled runs
skip uploading installers and have a separate queue from releases. Use **Run workflow** in
Application checks for a manual sweep.

No signing or notarization secret reaches CI: releases are signed on the publisher's Mac.
Workflows keep same-repository guards, read-only token permissions, SHA-pinned actions,
download-only caches and pinned frozen installs. They use synthetic agents; CI builds, installs
and smokes the x64 Linux packages but qualifies no signed or notarized Mac build, Windows
behaviour or paid provider. Dependabot's security updates arrive through `npm_and_yarn` with only
`package.json` changed, because GitHub has no Bun security updates; update the matching
`bun.lock` entry before the local check can pass. CodeQL default setup scans
JavaScript/TypeScript and Actions.
