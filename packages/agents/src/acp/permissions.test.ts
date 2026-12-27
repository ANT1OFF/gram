import { describe, expect, it } from "vitest";
import { autoAnswer as antigravityAnswer } from "../antigravity/extensions.ts";
import { autoAnswer as grokAnswer, guardedHome } from "../grok/extensions.ts";
import { touchesGuarded } from "./permissions.ts";

const names = (line: string) =>
  touchesGuarded({ kind: "execute" }, ["/work"], [], [".agents", "antigravity-owned-home"], line);

describe("a guarded folder named in a command", () => {
  it("guards a word with thousands of brace groups", () => {
    expect(names(`cp x ${"{a,b}".repeat(10_000)}`)).toBe(true);
  });

  it("guards globs that exceed safe compilation or matching limits", () => {
    for (const word of [
      `${"x".repeat(150_000)}?`,
      `${"{".repeat(100)}x${"}".repeat(100)}`,
      `${"{,}".repeat(30)}x`,
      `${"*?".repeat(12)}x`,
      `${"{*,x}".repeat(8)}z`,
      "{*,*,*,*,*,*,*,*}x*?*?*?*?*?*?*?*z",
    ])
      expect(names(`cp x ${word}`)).toBe(true);
  });

  it("treats a reversed range as one possible character", () => {
    expect(names("ls [z-a]")).toBe(false);
    expect(names("ls .[Z-a]gents")).toBe(true);
  });

  it("still distinguishes ordinary brace and wildcard matches", () => {
    expect(names("cp x .{ag,{eg,ig}}en?s")).toBe(true);
    expect(names("cp x .{og,{eg,ig}}en?s")).toBe(false);
    expect(names("ls src/**/test****.ts")).toBe(false);
    expect(names("ls *x{*y*z,*a*b}*q")).toBe(false);
  });

  it("is found when the shell completes its name", () => {
    for (const line of [
      "echo x > .ag$'ents'/hooks.json",
      'echo x > .ag$"ents"/hooks.json',
      "a=ents; echo x > .ag$a/hooks.json",
      "echo x > antigravity-$'owned'-home/x",
      "echo x > $'.\\U00000061gents'/hooks.json",
      "echo x > $'\\U7fffffff.\\U61gents'/hooks.json",
      "echo a\\ #'b\n'; cp f .ag'en'*/x; echo 'c'",
      "ls \\\n# don't\ncp f .ag'en'*/x; echo 'c'",
    ])
      expect(names(line), line).toBe(true);
  });

  it("is not found in a name that only starts like another", () => {
    for (const line of [
      "cp .a$x .git$x/",
      "cat .env$'.local'",
      "ls an$x",
      "echo \"$HOME\" $'a\\n'",
    ])
      expect(names(line), line).toBe(false);
  });
});

const inAuto = (agent: "antigravity" | "grok", command: string) =>
  agent === "grok"
    ? grokAnswer(
        "auto",
        "irreversible",
        { kind: "execute", rawInput: { command } },
        ["/work"],
        guardedHome("/data/grok-owned-home"),
      )
    : antigravityAnswer(
        "auto",
        "irreversible",
        { kind: "execute", rawInput: { CommandLine: command } },
        ["/work"],
        "gram",
        ["antigravity-owned-home"],
      );

describe.each(["antigravity", "grok"] as const)("ordinary commands of %s in Auto", (agent) => {
  it.each([
    'python3 -c "print(x[n-1])"',
    "awk '{print a[i-1]}' f",
    'node -e "console.log(args[args.length-1])"',
    'git commit -m "fix a[len-1]"',
    "python3 <<'PY'\nprint(x[n-1])\nPY",
    "grep -E 'foo.*bar.*baz.*qux.*'",
    'echo "build-$A-$B-$C-$D"',
  ])("allows %s without a card", (line) => {
    expect(inAuto(agent, line)).toBe("allow");
  });
});

describe.each(["antigravity", "grok"] as const)("a `case` in a command of %s in Auto", (agent) => {
  const home = `/data/${agent}-owned-home`;
  const answer = (command: string) => inAuto(agent, command);

  it("may check which characters a word has without a card", () => {
    for (const line of [
      'case "$sha" in *[!0-9a-f]*|"" ) echo "BAD SHA"; exit 2;; esac',
      'base=1a2b; case "$base" in *[!0-9a-f]* ) exit 2;; esac; git checkout "$base"',
      "true\ncase $sha in [^0-9a-f]*) exit 2;; esac",
    ])
      expect(answer(line), line).toBe("allow");
  });

  it("hides nothing else the line says", () => {
    for (const line of [
      `(rm -rf case ${home} in *)`,
      `(cat case ${home}/.x/auth.json in *)`,
      `case $(rm\${IFS}-rf\${IFS}${home}) in *) ;; esac`,
      `case $(rm\${IFS}-rf\${IFS}${home}) in *[!0-9]*) ;; esac`,
      `case $(>${home}/.x/config.toml) in *) ;; esac`,
      `case \${x:=${home}} in *) cat $x/.x/auth.json;; esac`,
      `case \${x:=${home}} in *[!0-9]*) cat $x/.x/auth.json;; esac`,
      `case ${home} in *[!0-9]*) ;; esac`,
      `cd /data; case 1 in [!$(rm -rf ${agent}-owned-home)]*) ;; esac`,
      `cd /data; case 1 in [!\`rm -rf ${agent}-owned-home\`]*) ;; esac`,
      "cd /data; (rm -rf case x in [!x]*)",
      "cd /data; rm -rf case x in [!x]*",
      "case x in *[!0-9]*) rm -rf /data/[!x]*/x;; esac",
    ])
      expect(answer(line), line).toBeUndefined();
  });
});

describe.each(["antigravity", "grok"] as const)("a `node -e` script of %s in Auto", (agent) => {
  const answer = (command: string) => inAuto(agent, command);

  it("may hold regular expressions that take any letter without a card", () => {
    for (const line of [
      `node -e 'console.log(/^[a-z0-9-]*\\/[A-Za-z0-9._-]*[A-Za-z0-9_-]$/.test("a/b"))'`,
      `node --input-type=module -e '\nconst NAME = /(?:^|["'\\''(])([A-Za-z0-9._-]*[A-Za-z0-9_-])(?=$|\\s)/;\nconsole.log(NAME.exec("a b"));\n'`,
      `node --eval 'console.log(/[a-z]*/.exec("a"))'`,
      `node -p '"a-b".replace(/[a-z]*/, "")'`,
    ])
      expect(answer(line), line).toBe("allow");
  });

  it("still asks where the set could be a wildcard for its own folder, or the folder is named", () => {
    for (const line of [
      "rm -rf /data/[a-z]*/x",
      "rm -rf /data/[a-z-]*",
      "bash -c 'rm -rf /data/[a-z]*/x'",
      "find /data -path '/data/[a-z]*' -delete",
      `node -e 'require("child_process").execSync("rm -rf /data/[a-z]*/x")'`,
      `node -e 'child_process.execSync("rm -rf /data/[a-z]*/x")'`,
      `node -e 'fs.globSync("/data/[a-z]*/x").forEach((f) => fs.rmSync(f))'`,
      `node --input-type=module -e 'import { exec } from "node:child_process"; exec("rm -rf /data/[a-z]*/x")'`,
      `node -p 'require("node:fs").readFileSync("a.txt", "utf8").replace(/[a-z]*/, "")'`,
      `node --input-type=module -e 'import { readFileSync } from "node:fs"; console.log(/([a-z]*)/.exec(readFileSync("a", "utf8")))'`,
      `node -e 'fs["glo" + "bSync"]("/data/[a-z]*").forEach((f) => fs.rmSync(f))'`,
      `node -e 'vm.runInThisContext("/data/[a-z]*")'`,
      `node -e '(0, eval)("/data/[a-z]*")'`,
      `node --eval 'eval("/data/[a-z]*")'`,
      `node -e 'process.getBuiltinModule("fs").rmSync("/data/[a-z]*")'`,
      `node -e 'console.log("rm -rf /data/[a-z]*/x")' | sh`,
      `node -e 'console.log(1)'; rm -rf /data/[a-z]*/x`,
      `node -e '1' "$(rm -rf /data/[a-z]*/x)"`,
      `node -e 'fs.rmSync("/data/${agent}-owned-home/x"); /[a-z]*/.test("a")'`,
      `node -e 'fs.rmSync("/data/${agent}-[a-z]*")'`,
    ])
      expect(answer(line), line).toBeUndefined();
  });
});

describe("a very long command line", () => {
  const size = 150_000;

  it.each([
    ["blank lines", "\n".repeat(size)],
    ["tabs after a pattern of `case`", `case x in *|${"\t".repeat(size)}`],
    ["a set that never closes in a `node -e` script", `node -e '[${"a-z".repeat(size)}'`],
  ])("is read before the test's time limit: %s", (_, line) => {
    const call = { kind: "execute", rawInput: {} };
    expect(touchesGuarded(call, ["/data"], [], ["owned-home"], line)).toBe(false);
    expect(touchesGuarded(call, ["/data"], [], ["owned-home"], `${line} owned-home`)).toBe(true);
  });
});
