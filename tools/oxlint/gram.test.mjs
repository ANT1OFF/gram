import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ALLOWLISTS, MAX_LINES } from "./allowlists.mjs";
import { addedComments } from "./no-comment.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// The test runner already runs files in parallel. A single fixture does not
// need a full pool of lint threads. The allowlist batches share two.
const oxlint = (files) => [
  join(root, "node_modules/oxlint/bin/oxlint"),
  files.length > 1 ? "--threads=2" : "--threads=1",
  "--format",
  "json",
];

/** Lints each source as a file of its own in one oxlint run, and returns each file's diagnostics. */
const lintBatch = (fixtures, sharedRule) => {
  const dir = mkdtempSync(join(tmpdir(), "gram-fork-rule-"));
  try {
    const files = fixtures.map(({ source, name }) => {
      const file = join(dir, name);
      writeFileSync(file, source);
      return file;
    });
    const config = join(dir, "oxlint.json");
    writeFileSync(
      config,
      JSON.stringify({
        categories: { correctness: "off" },
        jsPlugins: [join(root, "tools/oxlint/gram.mjs")],
        rules: sharedRule ? { [sharedRule]: "error" } : undefined,
        overrides: sharedRule
          ? undefined
          : fixtures.map(({ name, rule, setting }) => ({
              files: [`**/${name}`],
              rules: { [rule]: setting },
            })),
      }),
    );
    // Standalone lint fixtures must work without Effect or built workspace packages.
    // Bound the direct Node subprocess independently of Vitest's event-loop timeout.
    const result = spawnSync(process.execPath, [...oxlint(files), "--config", config, ...files], {
      env: sharedRule ? process.env : { ...process.env, GRAM_CHECK_ALL_COMMENTS: "1" },
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 2 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    const output = JSON.parse(result.stdout);
    expect(result.status, result.stderr).toBe(output.diagnostics.length ? 1 : 0);
    expect(output.number_of_files).toBe(files.length);
    const byFile = Map.groupBy(output.diagnostics, (d) => resolve(dir, d.filename));
    return files.map((file) => byFile.get(file) ?? []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

// Collect independent rule examples alongside their assertions. One CLI run
// checks each example in its own file with only its own rule enabled.
const ruleFixtures = [];
let ruleDiagnostics;
const probeRules = (
  sources,
  rule = "gram/no-bare-fork",
  extension = ".ts",
  setting = "error",
  names,
) => {
  const start = ruleFixtures.length;
  sources.forEach((source, i) => {
    ruleFixtures.push({
      source,
      rule,
      setting,
      name: names?.[i] ?? `fixture-${start + i}${extension}`,
    });
  });
  return () => ruleDiagnostics.slice(start, start + sources.length);
};
const probeRule = (source, rule, extension) => {
  const results = probeRules([source], rule, extension);
  return () => results()[0];
};
beforeAll(() => {
  expect(new Set(ruleFixtures.map(({ name }) => name)).size).toBe(ruleFixtures.length);
  ruleDiagnostics = lintBatch(ruleFixtures);
});

/** Run a rule once over its pending files, preserving each source's parser and diagnostics. */
const pendingCounts = (rule, files) => {
  const counts = new Map();
  beforeAll(() => {
    if (!files.length) return;
    const diagnostics = lintBatch(
      files.map((file, i) => ({
        source: readFileSync(join(root, file), "utf8"),
        name: `fixture-${i}${extname(file)}`,
      })),
      rule,
    );
    files.forEach((file, i) => counts.set(file, diagnostics[i].length));
  });
  return counts;
};

// Register sources as the suites are collected. The root hook lints them all
// in their target packages with the same repository config and a single CLI.
const configFixtures = [];
let configCodes;
const probeConfig = (dir, source, ext = ".ts") => {
  const index = configFixtures.push([dir, source, ext]) - 1;
  return () => configCodes[index];
};
beforeAll(() => {
  const files = configFixtures.map(([dir, , ext], i) =>
    join(root, dir, `.gram-lint-probe-${process.pid}-${i}${ext}`),
  );
  try {
    files.forEach((file, i) => writeFileSync(file, configFixtures[i][1]));
    const result = spawnSync(process.execPath, [...oxlint(files), ...files], {
      cwd: root,
      // The comment probe is an untracked fixture, outside the usual changed-file list.
      env: { ...process.env, GRAM_CHECK_ALL_COMMENTS: "1" },
      encoding: "utf8",
      timeout: 20_000,
      killSignal: "SIGKILL",
    });
    if (result.error) throw result.error;
    const output = JSON.parse(result.stdout);
    expect(output.number_of_files, result.stderr).toBe(files.length);
    configCodes = files.map((file) =>
      output.diagnostics.filter((d) => resolve(root, d.filename) === file).map((d) => d.code),
    );
  } finally {
    for (const file of files) rmSync(file, { force: true });
  }
});

describe("no-contract-double-cast", () => {
  const rule = "gram(no-contract-double-cast)";
  const dir = "packages/contracts/src";
  const casts = [
    "export const read = (raw: object) => raw as unknown as Message;",
    "export const read = (raw: object) => <Message>(<any>raw);",
    "export const read = (raw: object) => (raw as never) as Message;",
  ].map((source) => probeConfig(dir, source));
  const checked = probeConfig(
    dir,
    "export const read = (raw: unknown) => typeof raw === 'string' ? { name: raw } as const : undefined;",
  );
  const fixture = probeConfig(dir, "export const fake = {} as unknown as Message;", ".test.ts");
  it("rejects contract escapes in syntax-only lint and leaves checked values and test fixtures alone", () => {
    for (const cast of casts) expect(cast()).toContain(rule);
    expect(checked()).not.toContain(rule);
    expect(fixture()).not.toContain(rule);
  });
});

describe("no-bare-fork", () => {
  const names = ["fork", "forkChild", "forkDetach", "forkDaemon", "runFork", "runForkWith"];
  const directResults = probeRules(
    names.map(
      (name) => `import * as E from "effect/Effect";\nE.${name}(task);\nE["${name}"](task);`,
    ),
  );
  const imported = [
    'import { Effect } from "effect"; Effect.runFork(task);',
    'import { Runtime as R } from "effect"; R.runFork(runtime)(task);',
    'import * as R from "effect/Runtime"; R["runFork"](runtime)(task);',
    'import { runFork as launch } from "effect/Effect"; launch(task);',
    'import { runFork as launch } from "effect/Runtime"; launch(runtime)(task);',
    'import { runFork as launch } from "effect/Effect"; task.pipe(launch);',
    'import { runForkWith as launch } from "effect/Effect"; task.pipe(launch(context));',
    'import { runFork as launch } from "effect/Runtime"; pipe(runtime, launch);',
    'import * as effect from "effect"; effect.Effect.runFork(task);',
    'import * as effect from "effect"; effect.Runtime.runFork(runtime)(task);',
  ];
  const importedResults = probeRules(imported);
  it("rejects every bare fork and runner, including aliases and computed access", () => {
    const direct = directResults();
    names.forEach((name, i) => {
      expect(direct[i], name).toHaveLength(2);
      expect(
        direct[i].every((value) => value.message.includes(`Effect.${name}`)),
        name,
      ).toBe(true);
    });
    importedResults().forEach((diagnostics, i) => expect(diagnostics, imported[i]).toHaveLength(1));
  });

  const scoped = probeRule(`
      import * as Effect from "effect/Effect";
      import * as FiberSet from "effect/FiberSet";
      import { forkScoped } from "effect/Effect";
      import { runFork as launch } from "effect/Effect";
      task.pipe(forkScoped);
      Effect.forkScoped(task);
      Effect.forkIn(task, scope);
      FiberSet.makeRuntime();
      const Runtime = { runFork() {} };
      Runtime.runFork();
      function callback(Effect) { Effect.runFork(task); }
      function named(launch) { task.pipe(launch); }
      const object = { launch: 1 };
      object.launch;
      named(object);
      callback(Runtime);
    `);
  it("allows scoped forks, managed runtimes and unrelated or shadowed objects", () => {
    expect(scoped()).toEqual([]);
  });

  const entry = probeRule(`import * as Effect from "effect/Effect";
      // oxlint-disable-next-line gram/no-bare-fork -- process entry point
      Effect.runFork(task);
    `);
  it("allows an entry point with a reason on the line above", () => {
    expect(entry()).toEqual([]);
  });
});

describe("no-focused-tests", () => {
  const focused = probeRule(
    `import { describe, it } from "@effect/vitest";
      it.only("a", () => {});
      test.only("b", () => {});
      describe.only("c", () => {});
      it.effect.only("d", () => effect);
      it.live.only("e", () => effect);
      describe.skipIf(windows).only("f", () => {});
      it.only.each([1])("g %s", () => {});
      it["only"]("h", () => {});
    `,
    "gram/no-focused-tests",
  );
  it("refuses .only on cases and suites, plain, @effect/vitest and conditional", () => {
    const found = focused();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  const unfocused = probeRule(
    `import { it } from "vitest";
        it("a", () => {});
        it.skip("b", () => {});
        it.effect("c", () => effect);
        const options = { only: true };
        options.only;
        filters.only("x");
      `,
    "gram/no-focused-tests",
  );
  it("leaves other .only and unfocused tests alone", () => {
    expect(unfocused()).toEqual([]);
  });
});

describe("no-raw-path", () => {
  const rule = "gram/no-raw-path";

  const raw = probeRule(
    `import * as fs from "node:fs";
      import { realpath } from "node:fs/promises";
      import { realpathSync as real, promises } from "fs";
      fs.realpathSync.native(a);
      fs.promises.realpath(a);
      promises.realpath(a);
      const { realpathSync: sync } = fs;
      const { realpath: later } = fs.promises;
    `,
    rule,
  );
  it("refuses a raw realpath, imported or reached through fs", () => {
    const found = raw();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([2, 3, 4, 5, 6, 7, 8]);
  });

  const prefix = probeRule(
    `rel.startsWith("..");
      rel.startsWith(\`..\${sep}\`);
      path.startsWith(\`\${root}/\`);
      path.startsWith(\`\${root}\${sep}\`);
      path.startsWith(\`\${root}\${nodePath.sep}\`);
      path.startsWith(root + sep);
      path.startsWith(resolve(dir, from) + "/");
      rel.startsWith(".." + sep);
    `,
    rule,
  );
  it("refuses prefix tests standing in for containment", () => {
    const found = prefix();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(found[0].message).toContain("..build");
  });

  const helpers = probeRule(
    `import { isInside, realPath } from "@gram/git";
        const probe = { realpath: (p) => p };
        probe.realpath(a);
        isInside(root, path);
        await realPath(a);
        name.startsWith(".");
        url.startsWith(\`\${origin}/api\`);
        line.startsWith(\`\${prefix}:\`);
      `,
    rule,
  );
  it("allows the path module's helpers and unrelated prefixes and members", () => {
    expect(helpers()).toEqual([]);
  });

  const source = 'import { realpath } from "node:fs/promises";\nexport const r = realpath;\n';
  const server = probeConfig("packages/server/src", source);
  const git = probeConfig("packages/git/src", source);
  const shell = probeConfig("packages/shell/src", source);
  it("is on for the server and git packages under the repository's own config, off elsewhere", () => {
    expect(server()).toContain("gram(no-raw-path)");
    expect(git()).toContain("gram(no-raw-path)");
    expect(shell()).not.toContain("gram(no-raw-path)");
  });

  // The allowlist only shrinks: a pending file that no longer breaks the rule must come off it.
  const files = ALLOWLISTS["no-raw-path"].pending;
  const counts = pendingCounts(rule, files);
  it.each(files)("still has an unmoved site in %s", (file) => {
    expect(counts.get(file)).toBeGreaterThan(0);
  });
});

describe("no-day-math", () => {
  const rule = "gram/no-day-math";

  const days = probeRule(
    `const a = 86_400_000;
      const b = 24 * 60 * 60 * 1000;
      const c = 8 * 24 * 60 * 60_000;
      const d = 24 * 3_600_000;
      const e = 60 * 60 * 24;
      const f = now - days * 864e5;
      const g = date.getTimezoneOffset();
      date.setHours(0, 0, 0, 0);
    `,
    rule,
  );
  it("refuses a day spelled in milliseconds or seconds, and offset-based local days", () => {
    const found = days();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  const hours = probeRule(
    `import { DAY_MS, plusDays } from "./zone-time.ts";
        const a = 60 * 60 * 1000;
        const b = 12 * 60 * 60_000;
        const c = 7 * DAY_MS;
        const d = 1024 * 1024;
        const e = plusDays(today, -1);
        date.setUTCHours(0);
      `,
    rule,
  );
  it("allows hours, minutes and the module's own names", () => {
    expect(hours()).toEqual([]);
  });

  const files = ALLOWLISTS["no-day-math"].pending;
  const counts = pendingCounts(rule, files);
  it.each(files)("still has an unmoved site in %s", (file) => {
    expect(counts.get(file)).toBeGreaterThan(0);
  });
});

describe("no-adhoc-lock", () => {
  const rule = "gram/no-adhoc-lock";

  const semaphores = probeRule(
    `import * as Semaphore from "effect/Semaphore";
      const a = new Map<string, Semaphore.Semaphore>();
      let b: Map<ThreadId, Semaphore.Semaphore> | undefined;
      const c = new Map<string, Semaphore>();
    `,
    rule,
  );
  it("refuses a map of semaphores, made or declared", () => {
    const found = semaphores();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([2, 3, 4]);
  });

  const allowed = probeRule(
    `import * as Semaphore from "effect/Semaphore";
        const lock = Semaphore.makeUnsafe(1);
        const locks = makeKeyedLock<ThreadId>();
        const seen = new Map<string, number>();
      `,
    rule,
  );
  it("allows a single semaphore, the keyed lock and other maps", () => {
    expect(allowed()).toEqual([]);
  });

  const files = ALLOWLISTS["no-adhoc-lock"].pending;
  const counts = pendingCounts(rule, files);
  it.each(files)("still has an unmoved site in %s", (file) => {
    expect(counts.get(file)).toBeGreaterThan(0);
  });
});

describe("no-sleep", () => {
  const rule = "gram/no-sleep";

  const timers = probeRule(
    `await page.waitForTimeout(500);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((r) => { setTimeout(r, 20); });
      const sleep = (ms) => new Promise(function (done) { return setTimeout(done, ms); });
      await Promise.race([work, new Promise((resolve) => setTimeout(() => resolve("late"), 9))]);
      await new Promise((resolve) => window.setTimeout(resolve, 5));
      await new Promise<void>((resolve) => globalThis.setTimeout(() => { resolve(); }, 5));
    `,
    rule,
  );
  it("refuses waitForTimeout and every spelling of a promise that is only a timer", () => {
    const found = timers();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  const sleep = "await new Promise((resolve) => setTimeout(resolve, 20));";
  const inTest = probeRule(sleep, rule, ".test.ts");
  const inProduct = probeRule(sleep, rule);
  const poll = probeRule("await page.waitForTimeout(5);", rule);
  it("says what to wait on instead, in tests and in product code", () => {
    expect(inTest()[0].message).toContain("vi.useFakeTimers()");
    expect(inProduct()[0].message).toContain("node:timers/promises");
    expect(poll()[0].message).toContain("expect.poll");
  });

  const events = probeRule(
    `import { setTimeout as sleep } from "node:timers/promises";
        await sleep(20);
        let timer;
        await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, 9); })]);
        clearTimeout(timer);
        await new Promise((resolve) => {
          child.once("exit", resolve);
          setTimeout(resolve, 1_000);
        });
        await new Promise((resolve) => setTimeout(() => console.log("x"), 5));
        await new Promise((resolve) => setImmediate(resolve));
        await expect(locator).toBeVisible();
      `,
    rule,
  );
  it("allows bounded waits that keep their timer, waits on events and the shared helpers", () => {
    expect(events()).toEqual([]);
  });

  const sleepProbe = probeConfig(
    "apps/web/src",
    "export const s = new Promise((r) => setTimeout(r, 1));\n",
  );
  it("is on everywhere under the repository's own config", () => {
    expect(sleepProbe()).toContain("gram(no-sleep)");
  });

  // The allowance only shrinks: a file that has lost a sleep must lower its count in the same change.
  const pending = Object.entries(ALLOWLISTS["no-sleep"].pending);
  const counts = pendingCounts(
    rule,
    pending.map(([file]) => file),
  );
  it.each(pending)("%s keeps exactly the %i sleeps it is allowed", (file, count) => {
    expect(counts.get(file), `lower ${file}'s count in tools/oxlint/allowlists.mjs`).toBe(count);
  });
});

describe("no-raw-effect", () => {
  const rule = "gram/no-raw-effect";

  const effectsOnly = probeRule(
    `import React, { useEffect, useLayoutEffect as before } from "react";
      import * as R from "react";
      export function A() {
        useEffect(() => {}, []);
        before(() => {});
        React.useEffect(() => {});
        R.useLayoutEffect(() => {}, []);
        R.useInsertionEffect(() => {});
      }
    `,
    rule,
    ".tsx",
  );
  it("refuses React's effects however they are imported", () => {
    const found = effectsOnly();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([4, 5, 6, 7, 8]);
  });

  const hooks = probeRules(
    [
      "useEffect(() => store.subscribe(read), [store]);",
      "useEffect(() => { const t = setTimeout(go, 9); return () => clearTimeout(t); }, []);",
      "useEffect(() => { focus(); }, []);",
      "useEffect(() => { latest.current = value; });",
    ].map((body) => `import { useEffect } from "react";\nexport function A() { ${body} }`),
    rule,
    ".tsx",
  );
  it("names the hook that fits what the effect does", () => {
    const [subscribes, timer, mount, latest] = hooks().map(([diagnostic]) => diagnostic.message);
    expect(subscribes).toContain("useSubscription(");
    expect(timer).toContain("@/lib/timers");
    expect(mount).toContain("useMountEffect(fn)");
    expect(latest).toContain("useLatest(value)");
    expect(subscribes).toContain("CONTRIBUTING.md#react-effects");
  });

  const source = `import { useEffect } from "./my-effects";
      import { useSubscription, useMountEffect } from "@/lib/effects";
      export function A() {
        useEffect(() => {});
        useSubscription(() => store.subscribe(read), [store]);
        useMountEffect(() => {});
      }
    `;
  const raw = `import { useEffect } from "react";\nuseEffect(() => {});\n`;
  const allowed = probeRules([source, raw], rule, ".tsx", "error", ["a.tsx", "a.test.tsx"]);
  it("allows the named effects, another module's useEffect, and tests", () => {
    const found = allowed();
    expect(found).toEqual([[], []]);
  });

  const updates = probeRule(
    `import { useState } from "react";
      import { useExternalSync, useSubscription } from "@/lib/effects";
      export function A({ value }) {
        const [shown, setShown] = useState(false);
        const [, dispatch] = React.useReducer(reduce, 0);
        useExternalSync(() => {
          if (value) setShown(true);
          dispatch(1);
          useStore.setState({ value });
        }, [value]);
        useSubscription(() => store.subscribe(() => setShown(true)), []);
        return shown;
      }
    `,
    rule,
    ".tsx",
  );
  it("refuses a state update as a named effect runs, not one in its callbacks", () => {
    const found = updates();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([7, 8]);
    expect(found[0].message).toContain("Compute the value in render");
  });

  const effects = probeConfig(
    "apps/web/src",
    `import { useEffect } from "react";
import { useSubscription } from "@/lib/effects";
export function Probe({ store }: { store: { subscribe: () => () => void } }) {
  useEffect(() => {});
  useSubscription(() => store.subscribe(), []);
  return null;
}
`,
    ".tsx",
  );
  it("is on under the repository's own config, with the named effects' dependencies checked", () => {
    const codes = effects();
    expect(codes).toContain("gram(no-raw-effect)");
    expect(codes.some((code) => /exhaustive-deps/.test(code))).toBe(true);
  });

  // The allowance only shrinks: a file that has lost a raw effect lowers its count in the same change.
  const pending = Object.entries(ALLOWLISTS["no-raw-effect"].pending);
  const counts = pendingCounts(
    rule,
    pending.map(([file]) => file),
  );
  it.each(pending)("%s keeps exactly the %i raw effects it is allowed", (file, count) => {
    expect(counts.get(file), `lower ${file}'s count in tools/oxlint/allowlists.mjs`).toBe(count);
  });
});

describe("no-timer", () => {
  const rule = "gram/no-timer";

  const globals = probeRule(
    `setTimeout(() => focus(), 0);
      window.setInterval(tick, 1000);
      globalThis.requestAnimationFrame(measure);
      self.requestIdleCallback(warm);
      const id = window["setTimeout"](run, 5);
    `,
    rule,
    ".tsx",
  );
  it("refuses each global timer, called bare or through window, globalThis and self", () => {
    const found = globals();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5]);
    expect(found[0].message).toContain("useFlash");
    expect(found[1].message).toContain("useNow");
    expect(found[2].message).toContain("useLayoutEffect");
    expect(found[3].message).toContain("usePreloadAfterPaint");
  });

  const local = probeRule(
    `import { setTimeout } from "node:timers/promises";
        await setTimeout(5);
        export const later = (setTimer = (f, ms) => f(ms)) => setTimer(run, 5);
        const requestAnimationFrame = (f) => f();
        requestAnimationFrame(run);
        clearTimeout(timer);
        cancelAnimationFrame(frame);
      `,
    rule,
  );
  const testFile = probeRule("setTimeout(run, 5);", rule, ".test.ts");
  it("allows a timer bound in the file, a clear, and test files", () => {
    expect(local()).toEqual([]);
    expect(testFile()).toEqual([]);
  });

  const timerProbe = probeConfig(
    "apps/web/src",
    "export const t = () => requestAnimationFrame(run);\n",
  );
  it("is on in the web app under the repository's own config", () => {
    expect(timerProbe()).toContain("gram(no-timer)");
  });

  // The allowance only shrinks: a file that has lost a timer must lower its count in the same change.
  const pending = Object.entries(ALLOWLISTS["no-timer"].pending);
  const counts = pendingCounts(
    rule,
    pending.map(([file]) => file),
  );
  it.each(pending)("%s keeps exactly the %i timers it is allowed", (file, count) => {
    expect(counts.get(file), `lower ${file}'s count in tools/oxlint/allowlists.mjs`).toBe(count);
  });
});

describe("no-comment", () => {
  const rule = "gram/no-comment";

  const comments = probeRule(
    `import x from "y";
      export function a() {
        // explain the next line
        return x; // trailing
      }
      /** A private helper. */
      const b = 2;
      /* a block */
      export const c = b;
      // TODO later
    `,
    rule,
  );
  it("refuses explanations, trailing notes, TODOs and docs on private code", () => {
    const found = comments();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([3, 4, 6, 8, 10]);
    expect(found[0].message).toContain("fix the cause");
    expect(found[2].message).toContain("export it");
  });

  const directives = probeRule(
    `// SPDX-License-Identifier: MIT
        /// <reference types="vite/client" />
        /** An export. */
        export function a() {}
        export interface I {
          /** A member. */
          m: string;
        }
        export const o = {
          /** A key. */
          k: 1,
        };
        /** A class. */
        export class C {
          /** A field. */
          f = 1;
        }
        // oxlint-disable-next-line no-debugger -- a breakpoint the test needs
        debugger;
        // @ts-expect-error the fixture is untyped
        const v = import(/* @vite-ignore */ "x");
        /** The default. */
        export default v;
      `,
    rule,
  );
  it("keeps directives, a license header and docs on exports and their members", () => {
    expect(directives()).toEqual([]);
  });

  const commentProbe = probeConfig("apps/web/src", "// a note\nexport const a = 1;\n");
  const testFile = probeRule("// a note\nexport const a = 1;\n", rule, ".test.ts");
  it("leaves tests alone and is on in product source under the repository's own config", () => {
    expect(testFile()).toEqual([]);
    expect(commentProbe()).toContain("gram(no-comment)");
  });

  it("counts only the comments a change adds, not those it moves or keeps", () => {
    const text = "// old\nexport const a = 1;\n// old\n// new\n";
    const at = (from) => ({ comment: { range: [from, text.indexOf("\n", from)] } });
    const refused = [at(0), at(text.indexOf("// old", 1)), at(text.indexOf("// new"))];
    const lines = (before) =>
      addedComments(refused, text, before).map(({ comment }) => comment.range[0]);
    expect(lines("export const a = 1;\n// old\n")).toEqual(
      refused.slice(1).map((r) => r.comment.range[0]),
    );
    expect(lines("// new\n// old\n// old\n")).toEqual([]);
    expect(lines(undefined)).toHaveLength(3);
  });
});

describe("disable-reason", () => {
  const rule = "gram/disable-reason";

  const missing = probeRule(
    `// oxlint-disable-next-line no-debugger
      debugger;
      /* eslint-disable no-console */
      const a = 1; // oxlint-disable-line no-unused-vars
      // eslint-disable-next-line no-debugger --
      debugger;
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- reads refs only
    `,
    rule,
  );
  it("refuses a directive that turns a rule off without saying why", () => {
    const found = missing();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 3, 4, 5, 7]);
    expect(found[4].message).toContain("react/exhaustive-deps");
  });

  const reasons = probeRule(
    `// oxlint-disable-next-line no-debugger -- a breakpoint the test needs
        debugger;
        /* eslint-disable no-console -- a CLI's output */
        /* eslint-enable no-console */
        // Directives here say why: see oxlint-disable-next-line in the docs.
        export const a = <div>{/* oxlint-disable-next-line x -- in JSX too */}</div>;
      `,
    rule,
    ".tsx",
  );
  it("allows a directive with its reason, re-enabling, and prose about directives", () => {
    expect(reasons()).toEqual([]);
  });

  const files = ALLOWLISTS["disable-reason"].pending;
  const counts = pendingCounts(rule, files);
  it.each(files)("still has a directive without a reason in %s", (file) => {
    expect(counts.get(file)).toBeGreaterThan(0);
  });
});

const codeLines = (n) =>
  Array.from({ length: n }, (_, i) => `export const v${i} = ${i};`).join("\n");

describe("max-lines", () => {
  const rule = "gram/max-lines";
  const small = ["error", { limit: 3, testLimit: 5, pending: {} }];

  const padded = `// a comment\n\n${codeLines(2)}\n/*\n * a block\n */\n\nexport const t = 1; // trailing\n`;
  const limits = probeRules(
    [padded, codeLines(4), codeLines(5), codeLines(6)],
    rule,
    ".ts",
    small,
    ["padded.ts", "over.ts", "fits.test.ts", "over.spec.ts"],
  );
  it("counts code lines only and holds source and tests to their own limits", () => {
    const found = limits();
    expect(found.map((d) => d.length)).toEqual([0, 1, 0, 1]);
  });

  it("asks for the entry of a listed file that fits under the limit again to go", () => {
    const file = "tools/oxlint/gram.test.mjs";
    const said = (count, limit) => {
      const setting = { limit, testLimit: limit, pending: { [file]: count } };
      return lint([file], setting).map((d) => d.message);
    };
    expect(said(9000, 8000)).toEqual([expect.stringContaining("Remove its entry")]);
    expect(said(9000, 10)).toEqual([]);
    expect(said(20, 10)).toEqual([expect.stringContaining("past its ratchet of 20")]);
  });

  // The list only shrinks: a listed file may not grow past its count, and one that fits under the
  // limit again comes off the list. Give the largest files separate batches
  // so no single five-second check needs to parse the entire list.
  const counts = (files) =>
    new Map(
      lint(files, { limit: 0, testLimit: 0, pending: {} }).map((d) => [
        d.filename,
        Number(/has (\d+) lines/.exec(d.message)[1]),
      ]),
    );
  function lint(files, options) {
    const dir = mkdtempSync(join(tmpdir(), "gram-max-lines-"));
    try {
      const config = join(dir, "oxlint.json");
      const setting = ["error", options];
      writeFileSync(
        config,
        JSON.stringify({
          categories: { correctness: "off" },
          jsPlugins: [join(root, "tools/oxlint/gram.mjs")],
          rules: { [rule]: setting },
        }),
      );
      const result = spawnSync(process.execPath, [...oxlint(files), "--config", config, ...files], {
        cwd: root,
        encoding: "utf8",
        timeout: 60_000,
        killSignal: "SIGKILL",
        maxBuffer: 8 << 20,
      });
      if (result.error) throw result.error;
      const output = JSON.parse(result.stdout);
      expect(output.number_of_files, result.stderr).toBe(files.length);
      return output.diagnostics;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  const batches = [1, 2, 3];
  it.each(batches)(
    "keeps every listed file over the limit and within its count (batch %i)",
    (batch) => {
      const entries = Object.entries(MAX_LINES.pending).filter(
        (_, i) => i % batches.length === batch - 1,
      );
      if (!entries.length) return;
      const lines = counts(entries.map(([file]) => file));
      const wrong = entries.flatMap(([file, count]) => {
        const limit = /\.(test|spec)\.[cm]?[jt]sx?$/.test(file)
          ? MAX_LINES.testLimit
          : MAX_LINES.limit;
        const now = lines.get(file) ?? 0;
        if (now <= limit) return [`${file} fits under ${limit} now (${now}): remove its entry`];
        if (now > count) return [`${file} grew to ${now}, past its entry ${count}: split it`];
        return [];
      });
      expect(wrong, "MAX_LINES.pending in tools/oxlint/allowlists.mjs").toEqual([]);
    },
  );
});

describe("lucide-stroke", () => {
  const rule = "gram/lucide-stroke";

  const stroke = probeRule(
    `import { Check, createLucideIcon as make } from "lucide-react";
      import * as Icons from "lucide-react";
      const Ring = make({ name: "ring", size: 24, node: [] });
      export const a = <Check strokeWidth={1.5} />;
      export const b = <Icons.X absoluteStrokeWidth />;
      export const c = <Ring className="size-3" strokeWidth={1.5} {...props} />;
    `,
    rule,
    ".tsx",
  );
  it("refuses a stroke on a Lucide icon, imported, namespaced or made with createLucideIcon", () => {
    const found = stroke();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([4, 5, 6]);
    expect(found[0].message).toContain("createLucideIcon");
  });

  const other = probeRule(
    `import { Check, createLucideIcon } from "lucide-react";
        import { Gauge } from "./gauge";
        const Ring = createLucideIcon({
          name: "ring",
          size: 24,
          node: [["circle", { r: "9", strokeWidth: "1.5", key: "ring" }]],
        });
        export const a = <svg strokeWidth={2}><circle strokeWidth="1.5" /></svg>;
        export const b = <Gauge strokeWidth={2} />;
        export const c = <Check className="size-icon-row" />;
        export const d = <Ring />;
        function Local({ Check }) { return <Check strokeWidth={1} />; }
      `,
    rule,
    ".tsx",
  );
  it("allows a stroke on Gram's own svg, on a node, and other props on an icon", () => {
    expect(other()).toEqual([]);
  });
});

describe("link-not-button", () => {
  const rule = "gram/link-not-button";

  const links = probeRule(
    `const a = <Button render={<Link to="/settings/usage" />} nativeButton={false} />;
      const b = (
        <Button size="sm" render={<Link to="/settings/diagnostics" />} nativeButton={false}>
          Details
        </Button>
      );
    `,
    rule,
    ".tsx",
  );
  it("refuses a Button that renders a Link", () => {
    const found = links();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 3]);
    expect(found[0].message).toContain("buttonVariants");
  });

  const allowed = probeRule(
    `const a = <Link to="/usage" className={buttonVariants({ variant: "outline" })} />;
        const b = <Button render={<a href="https://example.com" />} />;
        const c = <Button onClick={go}>Go</Button>;
      `,
    rule,
    ".tsx",
  );
  it("allows a Link styled as a button, and a Button that renders anything else", () => {
    expect(allowed()).toEqual([]);
  });
});

describe("button-pending", () => {
  const rule = "gram/button-pending";
  const kit = 'import { Button } from "@/components/ui/button";\n';

  const swaps = probeRule(
    `${kit}const a = <Button disabled={add.isPending}>{add.isPending ? "Adding…" : "Add server"}</Button>;
      const g = <Button>{step === "opening" ? "Opening…" : "Open"}</Button>;
      const b = (
        <Button size="sm">
          {pending ? "Checking out…" : needsPush ? "Push and check out" : "Check out"}
        </Button>
      );
    `,
    rule,
    ".tsx",
  );
  it("refuses pending words swapped by hand in the kit Button's label", () => {
    const found = swaps();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([2, 3, 6]);
    expect(found[0].message).toContain("pendingLabel");
  });

  const allowed = probeRule(
    `${kit}const a = <Button pending={add.isPending} pendingLabel="Adding…">Add server</Button>;
        const b = <Button>{open ? "Hide" : "Show"}</Button>;
        const c = <Button>{advanced ? "Advanced options…" : "Options…"}</Button>;
        const e = <Button>{advanced ? "Billing options…" : "Billing"}</Button>;
        const d = <p>{loading ? "Loading…" : "Done"}</p>;
      `,
    rule,
    ".tsx",
  );
  const external = probeRule(
    `import { Button } from "@base-ui/react/button";
        const a = <Button>{busy ? "Saving…" : "Save"}</Button>;
      `,
    rule,
    ".tsx",
  );
  it("allows the pending props, labels that end in an ellipsis without an action under way, and other buttons", () => {
    expect(allowed()).toEqual([]);
    expect(external()).toEqual([]);
  });

  const pending = Object.entries(ALLOWLISTS["button-pending"].pending);
  const counts = pendingCounts(
    rule,
    pending.map(([file]) => file),
  );
  it.each(pending)("keeps exactly its listed swaps in %s", (file, count) => {
    expect(counts.get(file)).toBe(count);
  });
});

describe("clock-24h", () => {
  const rule = "gram/clock-24h";

  const unpinned = probeRule(
    `new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
      new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit" });
      dateTimeFormat(undefined, { hour: "numeric" });
      new Date(at).toLocaleTimeString();
      new Date(at).toLocaleTimeString("en-US", { minute: "2-digit" });
      new Date(at).toLocaleDateString("en-US", { day: "numeric", hour: "numeric" });
      const OPTIONS = { hour: "2-digit", minute: "2-digit" } as const;
      Intl.DateTimeFormat(undefined, OPTIONS);
      new Intl.DateTimeFormat(undefined, { hour: "numeric", hourCycle: "h12" });
      new Intl.DateTimeFormat(undefined, { hour: "numeric", hour12: true });
      new Intl.DateTimeFormat(undefined, { hour: "numeric", hourCycle: "h24" });
    `,
    rule,
  );
  it("refuses a time of day formatted without a 24-hour cycle", () => {
    const found = unpinned();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5, 6, 8, 9, 10, 11]);
    expect(found[0].message).toContain("CLOCK_TIME");
  });

  const pinned = probeRule(
    `import { CLOCK_TIME } from "@/lib/time";
        const LOCAL = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
        new Intl.DateTimeFormat("en-US", { hour: "2-digit", hourCycle: "h23" });
        new Intl.DateTimeFormat("en-US", { timeStyle: "short", hour12: false });
        dateTimeFormat("en-GB", { ...LOCAL, second: "2-digit" });
        dateTimeFormat("en-GB", { ...CLOCK_TIME, ...(zone ? { timeZone: zone } : {}) });
        new Date(at).toLocaleTimeString(undefined, { ...LOCAL });
        new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
        dateTimeFormat("en-GB", { month: "long", year: "numeric" });
        new Intl.DateTimeFormat(locale, options);
        count.toLocaleString("en-US", { maximumFractionDigits: 0 });
        count.toLocaleString();
      `,
    rule,
  );
  it("allows a pinned 24-hour cycle, options it can't see, and dates and numbers alone", () => {
    expect(pinned()).toEqual([]);
  });

  const source = "export const t = new Date(0).toLocaleTimeString();\n";
  const web = probeConfig("apps/web/src", source);
  const server = probeConfig("packages/server/src", source);
  it("is on for the web app under the repository's own config", () => {
    expect(web()).toContain("gram(clock-24h)");
    expect(server()).not.toContain("gram(clock-24h)");
  });
});

// The runtime graph: the renderer and the shared packages load no Node or
// Electron, only the shell imports Electron at runtime, and no package imports an app.
describe("import boundaries", () => {
  const refused = [
    ["apps/web/src", 'import "node:path";'],
    ["apps/web/src", 'import { app } from "electron";'],
    ["apps/web/src", 'import "@gram/server";'],
    ["apps/web/src", 'import { HostRpcs } from "@gram/contracts/host";'],
    ["apps/web/src", 'import { ProfileFile } from "@gram/contracts/server";'],
    ["packages/contracts/src", 'import "node:fs";'],
    ["packages/contracts/src", 'import "@gram/git";'],
    ["packages/server/src", 'import { app } from "electron";'],
    ["packages/server/src", 'import "@gram/shell";'],
    ["packages/git/src", 'import "@gram/server";'],
    ["packages/shell/src", 'import "@gram/web/lib/time";'],
    ["apps/desktop/src/preload", 'import "node:fs";'],
    ["apps/desktop/src/preload", 'import { Channels } from "@gram/shell/core";'],
    ["apps/desktop/src/preload", 'import { createLogger } from "@gram/server/logging";'],
    ["apps/desktop/src/main", 'import "@gram/web";'],
    ["apps/desktop/src/main", 'import "@gram/agents";'],
    ["apps/desktop/src/main", 'import "@gram/server/main";'],
  ];
  const allowed = [
    ["apps/web/src", 'import "@gram/contracts";'],
    ["apps/web/src", 'import type { HostStatus } from "@gram/contracts/host";'],
    ["packages/server/src", 'import { HostRpcs } from "@gram/contracts/host";'],
    ["packages/server/src", 'import type { App } from "electron";'],
    ["packages/server/src", 'import "@gram/git";'],
    ["packages/shell/src", 'import { app } from "electron";'],
    ["apps/desktop/src/preload", 'import { contextBridge } from "electron";'],
    ["apps/desktop/src/preload", 'import { Channels } from "@gram/shell/channels";'],
    ["apps/desktop/src/preload", 'import type { DesktopBridge } from "@gram/contracts";'],
    ["apps/desktop/src/main", 'import { createLogger } from "@gram/server/logging";'],
  ];
  const probes = [...refused, ...allowed];
  for (const [i, [dir, source]] of probes.entries()) {
    const codes = probeConfig(dir, `${source}\nexport const probe = 1;\n`);
    const restricted = i < refused.length;
    it(`${restricted ? "refuses" : "allows"} in ${dir}: ${source}`, () => {
      expect(codes().includes("eslint(no-restricted-imports)")).toBe(restricted);
    });
  }
});

const importProbe = (specifier) => `import { x } from "${specifier}";\nexport const probe = x;\n`;

describe("no-cross-package-path", () => {
  const code = "gram(no-cross-package-path)";
  const git = probeConfig("packages/git/src", importProbe("../../server/src/main"));
  const server = probeConfig("packages/server/src", importProbe("../../../apps/web/src/main"));
  it("refuses a relative path out of one package's sources into another package or app", () => {
    expect(git()).toContain(code);
    expect(server()).toContain(code);
  });

  const relativeProbe = probeConfig("packages/server/src", importProbe("./main"));
  it("allows a relative path that stays inside the package", () => {
    expect(relativeProbe()).not.toContain(code);
  });
});

describe("settings-entry", () => {
  const rule = "gram/settings-entry";

  const plain = probeRule(
    `export const a = <Link to="/settings" />;
      export const b = <Link to={setup ? "/settings" : "/settings/diagnostics"} />;
      navigate({ to: "/settings" });
      navigate({ "to": \`/settings/\`, replace: false });
      router.navigate({ to: "/settings" as const });
    `,
    rule,
    ".tsx",
  );
  it("refuses a plain link or navigate to /settings, which pushes a copy of the open tab", () => {
    const found = plain();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5]);
    expect(found[0].message).toContain("useSettingsLink");
  });

  const allowed = probeRule(
    `export const a = <Link to="/settings/usage" />;
        export const b = <Link {...useSettingsLink()} />;
        navigate({ to: "/settings/routines" });
        router.preloadRoute({ to: "/settings" });
        export const c = { from: "/settings" };
      `,
    rule,
    ".tsx",
  );
  it("allows a tab's own address, a preload, and the helpers' links", () => {
    expect(allowed()).toEqual([]);
  });

  const source = 'navigate({ to: "/settings" });\n';
  const web = probeConfig("apps/web/src", source);
  const server = probeConfig("packages/server/src", source);
  it("is on for the web app under the repository's own config", () => {
    expect(web()).toContain("gram(settings-entry)");
    expect(server()).not.toContain("gram(settings-entry)");
  });
});

describe("remote-git-only", () => {
  const rule = "gram/remote-git-only";

  const reachesRemote = probeRule(
    `git(cwd, ["fetch", "--quiet", "origin", branch]);
      g(own, ["-c", "protocol.file.allow=always", "fetch", url, sha]);
      const args = ok ? ["push", "--quiet"] : ["push", "-u", "origin", branch];
      proc.run("git", ["ls-remote", "origin"], options);
      git(cwd, [...globals, "submodule", "update", "--init"]);
    `,
    rule,
  );
  it("refuses git that reaches a remote spelled outside remoteGit", () => {
    const found = reachesRemote();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 3, 4, 5]);
  });

  const local = probeRule(
    `remoteGit(cwd, ["fetch", "--quiet", "--end-of-options", "origin", branch]);
        remoteG(own, ["-c", "protocol.file.allow=always", "fetch", "--end-of-options", url, sha]);
        remoteGit(cwd, ok ? ["push", "--quiet"] : ["push", "-u", "--end-of-options", "origin", b]);
        remoteGit(cwd, ["push", \`--force-with-lease=\${ref}:\${oid}\`, "--end-of-options", r, s]);
        remoteGit(cwd, [...QUIET, "fetch", "--all", "--prune"]);
        git(cwd, ["remote", "get-url", "origin"]);
        git(cwd, ["submodule", "status"]);
        const action = ["push"];
        Schema.Literals(["push", "create_pr", "merge"]);
      `,
    rule,
  );
  it("allows remoteGit, a remote… wrapper of it, and git that stays local", () => {
    expect(local()).toEqual([]);
  });

  const options = probeRule(
    `remoteGit(cwd, ["fetch", "--quiet", "origin", branch]);
      remoteGit(cwd, ["fetch", ...args]);
      remoteGit(cwd, ["clone", "--", url, into]);
      remoteG(own, ["fetch", flag, "--end-of-options", "origin"]);
      remoteGit(cwd, ["push", \`\${name}\`, "--end-of-options", "origin"]);
    `,
    rule,
  );
  it("refuses a remote, ref, URL or folder where git still reads options", () => {
    const found = options();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("no-raw-git", () => {
  const rule = "gram/no-raw-git";

  const raw = probeRule(
    `import { execFileSync, spawn } from "node:child_process";
      execFileSync("git", ["status"]);
      spawn("gh", ["pr", "create"]);
      ChildProcess.make("npm", ["view", name]);
      execSync(\`git -C \${dir} log\`);
    `,
    rule,
  );
  it("refuses git, gh and npm started past Proc", () => {
    const found = raw();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([2, 3, 4, 5]);
  });

  const other = probeRule(`spawn("ssh", ["host"]); execFileSync("github-thing", []);`, rule);
  it("allows other programs", () => {
    expect(other()).toEqual([]);
  });

  const files = ALLOWLISTS["no-raw-git"].pending;
  const counts = pendingCounts(rule, files);
  it.each(files)("still has an unmoved site in %s", (file) => {
    expect(counts.get(file)).toBeGreaterThan(0);
  });
});

describe("web-preferences", () => {
  const rule = "gram/web-preferences";
  const kept = "sandbox: true, contextIsolation: true, nodeIntegration: false";

  const unsafe = probeRule(
    `new BrowserWindow({ webPreferences: { contextIsolation: true, nodeIntegration: false } });
      new BrowserWindow({ webPreferences: { ${kept}, sandbox: false } });
      new WebContentsView({ webPreferences: { ${kept.replace("false", "dev")} } });
      new BrowserWindow({ webPreferences: { ${kept}, ...(dev ? { nodeIntegration: true } : {}) } });
      new BrowserWindow({ webPreferences: { ${kept}, ...extra } });
      const a = (): WebPreferences => ({ sandbox: true, contextIsolation: false, nodeIntegration: false });
      const b: Electron.WebPreferences = { sandbox: true };
    `,
    rule,
  );
  it("refuses webPreferences that leave out or loosen the sandbox, isolation or Node", () => {
    const found = unsafe();
    expect(found.map((d) => d.labels[0].span.line)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(found[0].message).toContain("`sandbox: true` is missing");
  });

  const safe = probeRule(
    `new BrowserWindow({ webPreferences: { preload, ${kept}, ...(local ? { spellcheck: false } : {}) } });
        const site = (partition: string): WebPreferences => ({ partition, ${kept} });
        function view(): WebPreferences { return { ${kept}, webviewTag: false }; }
        const other = { preferences: { sandbox: false } };
      `,
    rule,
  );
  it("allows webPreferences that set all three, beside anything else", () => {
    expect(safe()).toEqual([]);
  });

  const source = "export const w = { webPreferences: { sandbox: false } };";
  const desktop = probeConfig("apps/desktop/src/main", source);
  const shell = probeConfig("packages/shell/src", source);
  it("holds the desktop app and the shell to it", () => {
    expect(desktop()).toContain("gram(web-preferences)");
    expect(shell()).toContain("gram(web-preferences)");
  });
});
