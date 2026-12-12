---
name: run-app
description: Start, drive and verify Gram with the repository's own commands. Use when asked to run, open or screenshot the app, to see a UI change working, to check a change beyond unit tests, or before writing a script to launch or drive the app: one of these already does it.
---

# Run and verify Gram

Use these commands; do not write your own launcher, port finder or screenshot script. Run from
the checkout's physical root (`pwd -P`). Which checks a task needs is in the
[verification matrix](../../../docs/VERIFICATION.md#task-verification-matrix). A command's
`--help`, or its script's header, has its flags.

## To see a UI change

- Without a server or agent: `bun run dev:mock`.
- A feature by its name in `docs/features.json`, headless: `bun run drive <feature>`. Read
  `<slug>.aria.yml` first, the picture second; see
  [reaching a feature](../../../docs/VERIFICATION.md#reaching-a-feature-by-name).
- One route in a fresh browser: `bun run dev:preview` (`--capture` for one headless picture).
  Read `initial.png`/`final.png`, the errors in `browser.jsonl` and the result in `preview.json`.
- Before/after pictures for the pull request: `bun run --filter @gram/web pr:shots`. Look at them
  before you claim anything; never commit them.
- If Playwright's Chromium is missing, install it as in
  [development](../../../docs/DEVELOPMENT.md#browser-and-native-prerequisites).

## To run the real app

- `bun run dev`: the local server and Vite with the echo fake agent. It prints a boot URL
  (`/?boot=…`); open that one, and keep it out of logs and PRs: it grants API access.
  [Run locally](../../../docs/DEVELOPMENT.md#run-locally) has its data folder and agent settings.
- `bun run dev:desktop`: Electron, server and Vite.

## To check a change

- While iterating: `bun run test <file.test.ts>`, then `bun run check:affected`.
- A UI flow: `bun run --filter @gram/web e2e <spec.ts> --workers=1`. Onboarding and
  subscriptions: `bun run e2e:smoke`.
- Docs only: `bun run check:scaffold`, `bun run fmt:check`, `bun run check:docs`.
- Before review: `bun run check`.
- Native sessions: the `verify-*.mjs` scripts in `apps/desktop/scripts`, each with a new evidence
  directory. A packaged build: `bun run --filter @gram/desktop verify:package`.

## To stop

Ctrl-C the command you started, or `bun run check:cancel` for this checkout's check. Never
`pkill -f`, `killall` or `kill $(pgrep …)`: other checkouts share the machine. Kill only the PIDs
your own command started.
