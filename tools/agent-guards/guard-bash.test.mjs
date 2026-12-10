import { describe, expect, it } from "vitest";

import { decide } from "./guard-bash.mjs";

const blocked = (command, currentBranch = "feature") => decide(command, { currentBranch }).block;

describe("guard-bash", () => {
  it("refuses stopping processes by pattern", () => {
    for (const command of [
      "pkill -f vite",
      "sudo pkill -9 -f 'node .*dev'",
      "killall node",
      "kill $(pgrep -f vitest)",
      "pgrep -f playwright | xargs kill -9",
      "cd apps/web && pkill -f vite",
      "bash -c 'pkill -f vite'",
    ])
      expect(blocked(command), command).toBe(true);
    for (const command of [
      "kill 4242",
      "pgrep -f vite",
      'rg -n "pkill -f" docs',
      "bun run check:cancel",
    ])
      expect(blocked(command), command).toBe(false);
  });

  it("refuses a push that updates main or master", () => {
    for (const command of [
      "git push origin main",
      "git push --force origin main",
      "git push -f origin master",
      "git push origin HEAD:main",
      "git push origin +feature:refs/heads/main",
      "git push origin :main",
      "git -C ../other push origin main",
      "git push --all origin",
      "git add -A && git commit -m wip && git push origin main",
    ])
      expect(blocked(command), command).toBe(true);
    expect(blocked("git push", "main")).toBe(true);
    expect(blocked("git push origin HEAD", "master")).toBe(true);
  });

  it("refuses Bun's own test runner and Bun's runtime, naming the fix", () => {
    for (const command of [
      "bun test",
      "bun test apps/web/src/app.test.ts",
      "bun --cwd apps/web test",
      "cd packages/server && bun test src/http",
      "bash -c 'bun test'",
      "FOO=1 bun test --watch",
      "/usr/local/bin/bun test",
    ]) {
      const verdict = decide(command);
      expect(verdict.block, command).toBe(true);
      expect(verdict.reason).toContain("`bun run test <file>`");
    }
    for (const command of [
      "bun --bun run dev",
      "bun run --bun vite",
      "bun --bun vitest run",
      "bunx --bun vitest",
      "bun x --bun vitest",
      "bun -b run dev",
      "bun run -b vite",
      "bunx -b vitest",
      "bun --bun=true run dev",
      "BUN_OPTIONS=--bun bun run dev",
      "BUN_OPTIONS=-b bun run dev",
      "BUN_OPTIONS='--smol --bun' bun run dev",
      "export BUN_OPTIONS=--bun",
    ]) {
      const verdict = decide(command);
      expect(verdict.block, command).toBe(true);
      expect(verdict.reason).toContain("Drop `--bun`");
    }
    for (const command of [
      "bun run test",
      "bun run test tools/agent-guards",
      "bun run --filter @gram/web test",
      "bun --filter @gram/web test",
      "bun install --frozen-lockfile",
      "bunx vitest run",
      "echo bun test",
      'rg -n "bun test|bun --bun" docs',
      'git commit -m "never bun test"',
      "bun run fmt -- --bun",
      "bun --filter=@gram/web test",
      "bun run build -b",
      "bunx eslint -b",
      "BUN_OPTIONS=--smol bun run dev",
    ])
      expect(blocked(command), command).toBe(false);
  });

  it("lets a feature branch push through", () => {
    for (const command of [
      "git push -u origin claude/fix-main-menu",
      "git push --force-with-lease origin feature",
      "git push origin main:feature",
      "git push",
      "git push origin HEAD",
      'git commit -m "never git push origin main"',
      "git fetch origin main",
    ])
      expect(blocked(command), command).toBe(false);
  });
});
