import { MessageId, ThreadId, type AgentEvent, type PermissionMode } from "@gram/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  AcpError,
  type AcpConnection,
  type AcpHandlers,
  type StartAcpAgent,
} from "../acp/connection.ts";
import {
  autoAnswer,
  billingLimits,
  connectorOf,
  grokCommands,
  grokPermission,
  guardedHome,
  savedResults,
  type Json,
  permissionParams,
  promptOf,
  transcriptOf,
} from "./extensions.ts";
import { makeGrokHost, SIGN_IN_MESSAGE, withHeadlessSignIn } from "./session.ts";

const command = (text: string) => ({ kind: "execute", rawInput: { command: text } });
const ROOTS = [tmpdir()];
const edit = (rawInput: Json, locations?: ReadonlyArray<Json>): Json => ({
  kind: "edit",
  rawInput,
  ...(locations === undefined ? {} : { locations }),
});

describe("Grok Build permissions", () => {
  it("asks under an outward gate whatever the mode, so Gram sees every command", () => {
    expect(grokPermission("bypassPermissions", "all")).toBe("ask");
    expect(grokPermission("auto", "irreversible")).toBe("ask");
    expect(grokPermission("bypassPermissions", undefined)).toBe("always-approve");
    expect(grokPermission("auto", undefined)).toBe("auto");
    for (const mode of ["default", "acceptEdits", "plan", "dontAsk"] as const)
      expect(grokPermission(mode, undefined)).toBe("ask");
  });

  it("lets through what a gated bypass session would run, except what the gate asks about", () => {
    expect(autoAnswer("bypassPermissions", "all", command("ls -la"), ROOTS)).toBe("allow");
    expect(
      autoAnswer("bypassPermissions", "all", command("git push origin main"), ROOTS),
    ).toBeUndefined();
    expect(
      autoAnswer("bypassPermissions", "irreversible", command("gh pr merge 12"), ROOTS),
    ).toBeUndefined();
    expect(autoAnswer("auto", "all", { kind: "edit", rawInput: {} }, ROOTS)).toBe("allow");
  });

  it("keeps outward review and gated Auto protection on a configured Grok home", () => {
    const guarded = guardedHome("/data/grok-owned-home");
    const write = command("touch /data/grok-owned-home/x");
    const external = { kind: "other", rawInput: { tool_name: "github__merge_pr", tool_input: {} } };
    for (const gate of ["all", "irreversible"] as const) {
      expect(autoAnswer("auto", gate, write, ROOTS, guarded)).toBeUndefined();
      expect(autoAnswer("bypassPermissions", gate, write, ROOTS, guarded)).toBe("allow");
      expect(autoAnswer("bypassPermissions", gate, external, ROOTS, guarded)).toBeUndefined();
      expect(
        autoAnswer(
          "bypassPermissions",
          gate,
          command("gh pr merge 12 # grok-owned-home"),
          ROOTS,
          guarded,
        ),
      ).toBeUndefined();
    }
    expect(
      autoAnswer(
        "bypassPermissions",
        "all",
        command("git push origin main # grok-owned-home"),
        ROOTS,
        guarded,
      ),
    ).toBeUndefined();
  });

  it("reads a name split up in a command as the shell would join it", () => {
    const guarded = guardedHome("/data/grok-owned-home");
    const asks = (line: string) => autoAnswer("auto", "all", command(line), ROOTS, guarded);
    for (const line of [
      "echo x > /data/grok-own''ed-home/x",
      'python3 write.py /data/grok-own""ed-home/x',
      "python3 write.py /data/grok-own\\ed-home/x",
      "python3 write.py /data/grok-own\\\ned-home/x",
      "python3 write.py $'/data/\\x67rok-owned-home/x'",
      "python3 write.py $'/data/grok-own\\145d-home/x'",
      "python3 write.py $'/data/grok-own\\u0065d-home/x'",
      "python3 write.py $'/data/grok\\55owned-home/x'",
      "cp f /data/*//.grok/",
      "cp f /data/*/./.grok/",
      'd=/data/grok-own; echo x > "${d}ed-home/x"',
      "a=ed-home; echo x > /data/grok-own$a/x",
      "echo x > /data/grok-$(whoami)-home/x",
      "echo x > /data/grok-`whoami`-home/x",
      "cat $GROK_HO''ME/config.toml",
      "echo x | tee /data/*/.grok/hooks/x",
      "# don't\nrm -rf /data/grok-'own'*/hooks",
      "cat <<EOF\nit's\nEOF\nrm -rf /data/grok-'own'*/hooks",
      '# say "hi\necho x > /data/grok-ow\\ned*/x',
      "# don't\nrm -rf /data/grok-'own'*/hooks # it's",
      "echo it\\'s; rm -rf /data/grok-'own'*/hooks; echo it\\'s",
      "echo $'it\\'s'; rm -rf /data/grok-'own'*/hooks; echo 'x'",
      "cp f /data/*\\\n/.grok/",
      "cp f /data/*/.gr\\\nok/",
      "cp f /data/*/.gr?k/",
      "cp f /data/*/.gro*/hooks",
      "cp f /data/*/.[g]rok/",
      "echo x > /data/[!x]*/.grok/config.toml",
      "rm -rf /data/*[!0-9]/.grok/hooks",
      "rm -rf /data/[!a-fh-z]*",
      "cd /data && rm -rf [!a-fh-z]*",
      "case $x in /data/*[!0-9]) cp f /data/[!x]*;; esac",
      "case $x in *[!0-9]*) cp f /data/[!x]*/x;; esac",
      "cp f /data/*/{.grok,x}/",
      "cp f /data/*/$'.grok'/",
      'cp f /data/*/$".grok"/',
      "cp f /data/*/$'.\\x67rok'/",
      "python3 -c \"import glob; print(glob.glob('/data/*/.grok/hooks'))\"",
    ])
      expect(asks(line), line).toBeUndefined();
    for (const line of [
      'echo "$HOME/notes" ${PWD}/src/*.ts',
      'for f in *.ts; do wc -l "$f" "${f%.ts}.js"; done',
      "awk '{print $1\"s\"}' names.txt",
      "cat $HOME/.grok/config.toml",
      "ls /data/*/src",
      'case "$sha" in *[!0-9a-f]*|"") exit 2;; esac',
      "case $sha in [!0-9a-f]*) exit 2;; esac",
      'x=1; case "$x" in *[!0-9]*) echo BAD;; esac; [ "${#x}" -eq 1 ] || exit 2',
      "ls /data/*/.git* /data/*/.gr*dle",
      "ls -d */.*",
      "# don't\ngrep -o '\"[^\"]*\"' package.json",
      'grep -o \'href="[^"]*"\' index.html',
      'grep -oE \'"name": *"[^"]*"\' package.json',
      'sed -n \'s/.*"version": *"\\([^"]*\\)".*/\\1/p\' package.json',
      'sed \'s/"[^"]*"/X/g\' a.txt',
      'rg -n \'data-testid="[^"]*"\' apps',
    ])
      expect(asks(line), line).toBe("allow");
  });

  it("lets a command list what is in Gram's home for Grok, and nothing more", () => {
    const home = "/data/grok-owned-home";
    const asks = (line: string, mode: PermissionMode = "auto") =>
      autoAnswer(mode, "irreversible", command(line), ROOTS, guardedHome(home));
    for (const line of [
      `ls ${home}`,
      `ls -la "$HOME/.cache" ${home}/.cache/ms-playwright 2>/dev/null || echo none`,
      `find /usr /opt ${home} -name 'chrome' -o -name 'chromium' -type f 2>/dev/null | head -50; ls node_modules/x | head`,
      `echo '---'; find /tmp ${home} -name 'chrome' -path '*playwright*' 2>/dev/null | head -20`,
      `find ${home} -maxdepth 2 \\( -name a -o -name b \\) | sort -u | wc -l`,
      `echo x\nls ${home}`,
      `command -v chromium || true; ls /opt ${home} | wc -l`,
    ])
      expect(asks(line), line).toBe("allow");
    for (const line of [
      `cat ${home}/.grok/auth.json`,
      `ls ${home} | cat - ${home}/.grok/auth.json`,
      `ls ${home}; rm -rf ${home}/.grok`,
      `ls ${home}; touch $_/x`,
      `ls ${home} > /tmp/names; xargs -a /tmp/names rm`,
      `ls ${home} | tee /tmp/names`,
      `ls ${home} | cat > /tmp/names`,
      `ls ${home} | xargs rm`,
      `ls ${home} |\nxargs rm`,
      `ls ${home} | head | sh`,
      `ls ${home} |& xargs rm`,
      `ls ${home} | sort -o /tmp/names`,
      `ls ${home} | uniq - /tmp/names`,
      `rm $(ls -d ${home}/*)`,
      `d=$(true; ls -d ${home}; true); echo x > $d/x`,
      `(ls -d ${home}) | xargs rm`,
      `{ ls -d ${home}; } | xargs rm`,
      `for f in a\ndo\nls -d ${home}\ndone | xargs rm`,
      `exec > /tmp/names; ls -d ${home}; xargs -a /tmp/names rm`,
      `xargs rm -rf <<EOF\nls ${home}\nEOF`,
      `bash -c 'true; ls ${home}; true' | xargs rm`,
      `bash -c "true; ls ${home}; true" | xargs rm`,
      `find ${home} -name x -delete`,
      `find ${home} -name x ''-delete`,
      `find ${home} -name x '-delete'`,
      `find ${home} -name x -del''ete`,
      `find ${home} -exec rm {} +`,
      `find ${home} -fprint /tmp/names`,
      `find ${home} *`,
      `find ${home} ''*`,
      `find ${home} $x`,
      `PATH=/tmp ls ${home}`,
      `PATH=/tmp; ls ${home}`,
      `export PATH=/tmp:/usr/bin; ls ${home}`,
      `printf -v PATH /tmp; ls ${home}`,
      `hash -p /tmp/ls ls; ls ${home}`,
      `X=1 exec > /tmp/names; ls -d ${home}; xargs -a /tmp/names rm`,
      `"exec" > /tmp/names; ls -d ${home}; xargs -a /tmp/names rm`,
      `> /tmp/names exec; ls -d ${home}; xargs -a /tmp/names rm`,
      `command exec > /tmp/names; ls -d ${home}; xargs -a /tmp/names rm`,
      `builtin exec > /tmp/names; ls -d ${home}; xargs -a /tmp/names rm`,
      `ls ${home} &`,
      `echo x > /tmp/a; ls ${home}`,
      `npx tool; ls ${home}`,
      `command chmod +x ls; ls ${home}`,
      `echo '/bin/cat "$1"/.grok/auth.json' > ls; chmod +x ls; wait -p PATH; ls ${home}`,
      `true; - eval 'ls() cat $1'; ls ${home}/.grok/auth.json`,
      `true; - exec > /tmp/n; ls -d ${home}/.grok/auth.json; xargs -a /tmp/n rm`,
      `zstyle : p .; zstyle -s : p PATH; ls ${home}`,
      `ls --zero -d ${home}/.grok/auth.json | wc -c --files0-from=-`,
      `ls --zero -d ${home}/.grok/auth.json | sort --files0-from=-`,
      `ls ${home} |`,
    ])
      expect(asks(line), line).toBeUndefined();
    expect(asks(`ls ${home}`, "default")).toBeUndefined();
    expect(asks(`ls ${home}`, "dontAsk")).toBe("deny");
    expect(asks(`ls ${home}; gh pr merge 1`)).toBeUndefined();
  });

  describe("a long connector answer Grok saved under its own home", () => {
    const home = "/data/grok-owned-home";
    const folder = `${home}/.grok/sessions/%2Fdata%2Fthreads%2Ft1/s-1/mcp`;
    const file = `${folder}/call-0d8f-8.txt`;
    const script = (...code: ReadonlyArray<string>) =>
      `python3 << 'PY'\np='${file}'\nraw=open(p).read()\n${code.join("\n")}\nPY`;
    const asks = (line: string, mode: PermissionMode = "auto", session = "s-1") =>
      autoAnswer(mode, "all", command(line), ROOTS, guardedHome(home), savedResults(home, session));

    it("is read with a command without a card in Auto", () => {
      for (const line of [
        `head -c 4000 ${file}`,
        `jq '.comments[] | .body' "${file}" | head; ls ${folder}/`,
        `grep -l x ${folder}/* && grep -n x ${folder}/call-*.txt`,
        `head -5 ${file}>/tmp/top.txt`,
        `python3 -c "\nimport json\np='${folder}/call-0d8f-2.json'\nwith open(p) as f:\n    data=json.load(f)\n# find messages\ndef walk(o, path=''):\n    return o.get('messages')\nprint(len(walk(data)))\n"`,
        `jq length ${folder}/*.json`,
        `python3 -c "\nimport json\np='${file}'\nprint(json.loads(open(p).read())['a'][:400] + '...')\n"`,
        `python3 - << 'PY'\nimport os\nbase="${folder}"\nprint(open(os.path.join(base, "call-1.txt")).read())\nPY`,
        script(
          `for f in raw.split():`,
          `    lines=[ln for ln in f.splitlines() if ln.startswith('+')]`,
        ),
        script(
          `for ln in raw.splitlines():  # it's one line`,
          `    print(f'{len(ln):4} {ln}', ln[:80])`,
        ),
        script(`"""It's a line's text: 'x'"""`, `print(rf"\\{ln}" if (ln := raw) else '')`),
      ])
        expect(asks(line)).toBe("allow");
    });

    it("still shows the card where a script could run the link command", () => {
      for (const line of [
        script(`import os; ln = 1; os.system('ln -s ' + p + ' m')`),
        script(`import subprocess as s; s.run(["ln", "-s", p, "m"])`),
        script(`import os; os.system("""\nln -s ${folder} m""")`),
        script(`import os; os.system(f"{'' or "ln -s a m"}")`),
        script(`import os; os.system(f"{"ln -s a m"}")`),
        script(`import os; os.system(f"{'' # }"\n}ln -s a m") # "`),
        script(`import os; os.system(f"{{ ln -s a m; }}")`),
        script(`import os, datetime as d; os.system(f"{d.date.today():ln -s a m}")`),
        script(`# coding: utf-7\nimport os; os.system(+ACI-ln -s a m+ACI-)`),
        script(`x = '`, `ln -s a m`),
        script(`for ln in raw: pass`) + `\nln -s ${folder} m`,
        script(`for ln in raw: pass`) + `; ln -s ${folder} m`,
        script(`for ln in raw: pass`).replace("'PY'\n", "'PY' | sh\n"),
        `bash << 'A'\n${script("x = 1", "A", `ln -s ${folder} m`)}`,
        `python3 << 'A'\nprint(1)\nA\nln -s ${folder} m\nA`,
        `cat ${file}; for ln in a; do ln -s ${folder} m; done`,
        `env -u for ln in -s ${folder}`,
        `$(echo ln) -s ${folder} m`,
        `python3 << 'PY'\nPY\nln -s ${folder} m\nPY`,
        script(`from sh import ln`, `ln("-s", p, "m")`),
        script(`from sh import (`, `  ln`, `)`, `link = ln`),
        script(`from sh import cat, \\`, `  ln`, `link = ln`),
        script(`from sh import *`, `link = ln`),
        script(`import sh`, `sh.ln("-s", p, "m")`),
        script(`import os`, `def said(): return"{ ln -s a m; }"`, `os.system(said())`),
        script(`import os`, `ln = 1`, `os.system(f"{ln=}")`),
      ])
        expect(asks(line), line).toBeUndefined();
    });

    it("still shows the card for the rest of that home, another session's, or a way out", () => {
      for (const line of [
        `cat ${file} > ${home}/.grok/config.toml`,
        `cat ${home}/.grok/sessions/x/s-1/chat.jsonl`,
        `cat ${folder}x/call-1.txt`,
        `cat ${folder}/call-1.json5 ${folder}/../auth.json`,
        `cat ${folder}/call-1.json/../../auth.json`,
        `cp -r ${folder}/plugins /tmp`,
        `echo x > ${folder}/../../../../config.toml`,
        `cd ${folder} && cat ../updates.jsonl`,
        `echo x > "$(dirname ${folder})/notes"`,
        `p=${folder}; echo x > \${p%/*}/notes`,
        `ln -s ${folder} ./m`,
        `cp -s ${folder} ./m`,
        `cp -r --symbolic-link ${folder} ./m`,
        `python3 -c "from pathlib import Path; Path('m').symlink_to('${folder}')"`,
        `env -C ${folder} ls`,
        `env -u X --chdir=${folder} ls`,
        `c''d ${folder} && c''d .\\./.\\./.\\./.\\. && echo x > x`,
        `cd ${folder}`,
        `cd ${folder} && tar -C.. -cf /tmp/a.tar .`,
        `p=${folder}/; cat $p../updates.jsonl`,
        `p=${folder}; cat "\${p%%sessions*}config.toml"`,
        `p=${folder}; echo x > "\${p%%s-1*}notes"`,
        `p=${folder}; echo x > \${p:0:26}/notes`,
        `python3 -c "import os; os.listdir(os.path.join('${folder}', os.pardir))"`,
        `python3 -c "from pathlib import Path; print(Path('${folder}').parent)"`,
        `python3 -c "p='${folder}'; open(p.split('/sessions')[0] + '/notes')"`,
        `python3 -c "p='${folder}'; open(p.replace('s-1/mcp', 'permission.toml'), 'w')"`,
        `echo ${folder} | sed 's|/sessions.*|/notes|' | xargs cat`,
        `cat ${file} $GROK_HOME/config.toml`,
        `cat ${file} /data/grok-own*/x`,
      ])
        expect(asks(line)).toBeUndefined();
      expect(asks(`cat ${file}`, "auto", "s-2")).toBeUndefined();
    });

    it("stays under the outward gate and the other modes", () => {
      expect(asks(`git push origin main # ${file}`)).toBeUndefined();
      expect(asks(`cat ${file}`, "default")).toBeUndefined();
      expect(asks(`cat ${file}`, "dontAsk")).toBe("deny");
    });
  });

  it("lets Gram's own app tools through in every mode, and no other server's", () => {
    const gram = { kind: "other", rawInput: { tool_name: "gram__list_open_prs", tool_input: {} } };
    const other = { kind: "other", rawInput: { tool_name: "github__merge_pr", tool_input: {} } };
    for (const mode of ["default", "dontAsk", "plan"] as const)
      expect(autoAnswer(mode, "all", gram, ROOTS)).toBe("allow");
    expect(autoAnswer("default", "all", other, ROOTS)).toBeUndefined();
    expect(autoAnswer("dontAsk", undefined, other, ROOTS)).toBe("deny");
  });

  it("shows the card in acceptEdits for an edit outside the thread's folders, or naming none", () => {
    const top = mkdtempSync(join(tmpdir(), "grok-edit-"));
    const cwd = join(top, "thread");
    const granted = join(top, "granted");
    mkdirSync(cwd);
    mkdirSync(granted);
    symlinkSync(top, join(cwd, "up"));
    const answer = (call: Json) => autoAnswer("acceptEdits", undefined, call, [cwd, granted]);
    expect(answer(edit({ file_path: "a.ts" }))).toBe("allow");
    expect(answer(edit({ file_path: join(granted, "b.ts") }))).toBe("allow");
    expect(answer(edit({ file_path: "../.bashrc" }))).toBeUndefined();
    expect(answer(edit({ file_path: "/home/me/.ssh/authorized_keys" }))).toBeUndefined();
    expect(answer(edit({ file_path: "up/.bashrc" }))).toBeUndefined();
    // A link's `..` goes from where the link points, and a dangling link's write creates its target.
    expect(answer(edit({ file_path: "up/thread/../.bashrc" }))).toBeUndefined();
    symlinkSync(join(top, "made-outside.sh"), join(cwd, "notes.sh"));
    expect(answer(edit({ file_path: "notes.sh" }))).toBeUndefined();
    expect(answer(edit({ file_path: "new/dir/c.ts" }))).toBe("allow");
    symlinkSync(join(top, "missing"), join(cwd, "gone"));
    expect(answer(edit({ file_path: "gone/x.ts" }))).toBeUndefined();
    // A root that is itself a link counts as where it points.
    symlinkSync(cwd, join(top, "linked-thread"));
    const viaLink = join(top, "linked-thread");
    expect(autoAnswer("acceptEdits", undefined, edit({ file_path: "a.ts" }), [viaLink])).toBe(
      "allow",
    );
    expect(answer(edit({ file_path: "a.ts" }, [{ path: "/etc/profile" }]))).toBeUndefined();
    expect(answer(edit({}))).toBeUndefined();
    expect(answer(edit({ file_path: 7 }))).toBeUndefined();
  });

  it("refuses in dontAsk, passes edits in acceptEdits, and shows the rest", () => {
    expect(autoAnswer("dontAsk", undefined, command("ls"), ROOTS)).toBe("deny");
    const inside = edit({ file_path: join(tmpdir(), "src/a.ts") });
    expect(autoAnswer("acceptEdits", undefined, inside, ROOTS)).toBe("allow");
    expect(autoAnswer("acceptEdits", undefined, command("ls"), ROOTS)).toBeUndefined();
    expect(autoAnswer("default", undefined, command("ls"), ROOTS)).toBeUndefined();
  });
});

const billing = (percent: number, type: string, prepaid?: number) => ({
  config: {
    creditUsagePercent: percent,
    currentPeriod: { type, start: "2026-11-16T08:00:00Z", end: "2026-11-23T08:00:00Z" },
    ...(prepaid === undefined ? {} : { prepaidBalance: { val: prepaid } }),
  },
});

describe("Grok Build plan usage", () => {
  it("reads a weekly credit period as the seven-day window, with its reset", () => {
    expect(billingLimits(billing(5, "USAGE_PERIOD_TYPE_WEEKLY"))).toEqual([
      {
        window: "seven_day",
        utilization: 0.05,
        status: "allowed",
        resetsAt: Date.parse("2026-11-23T08:00:00Z"),
      },
    ]);
  });

  it("says a spent allowance is at its limit unless prepaid credits carry on", () => {
    expect(billingLimits(billing(100, "USAGE_PERIOD_TYPE_WEEKLY"))[0]).toMatchObject({
      status: "rejected",
      utilization: 1,
    });
    expect(billingLimits(billing(100, "USAGE_PERIOD_TYPE_WEEKLY", 500))[0]).toMatchObject({
      credits: true,
      creditsAvailable: true,
    });
  });

  it("gives no window for a monthly period or a reading without a share", () => {
    expect(billingLimits(billing(40, "USAGE_PERIOD_TYPE_MONTHLY"))).toEqual([]);
    expect(billingLimits({ config: {} })).toEqual([]);
  });
});

const replayed = (sessionUpdate: string, extra: Record<string, unknown>, at: number) => ({
  sessionId: "s",
  update: { sessionUpdate, ...extra },
  _meta: { agentTimestampMs: at },
});

describe("Grok Build session content", () => {
  it("sends images inline and other attachments as links to their files", async () => {
    const blocks = await promptOf(
      {
        text: "Look",
        attachments: [
          { path: "/work/shot.png", name: "shot.png", mediaType: "image/png" },
          { path: "/work/notes.md", name: "notes.md" },
        ],
      },
      async () => new Uint8Array([1, 2, 3]),
    );
    expect(blocks).toEqual([
      { type: "text", text: "Look" },
      { type: "image", mimeType: "image/png", data: "AQID" },
      { type: "resource_link", uri: "file:///work/notes.md", name: "notes.md" },
    ]);
  });

  it("reads Grok's commands as slash commands with their hints", () => {
    expect(
      grokCommands({
        availableCommands: [
          { name: "compact", description: "Compress history", input: null },
          { name: "goal", description: "Set a goal", input: { hint: "<objective>" } },
        ],
      }),
    ).toEqual([
      { name: "compact", description: "Compress history" },
      { name: "goal", description: "Set a goal", argumentHint: "<objective>" },
    ]);
  });

  it("reports each server's state, Gram's own as built in and never switched", () => {
    expect(
      connectorOf({ name: "gram", session: { enabled: true, status: "ready" } }),
    ).toMatchObject({ status: "connected", builtIn: true });
    expect(
      connectorOf({
        name: "x",
        session: { enabled: true, status: "unavailable", authRequired: true },
      }),
    ).toMatchObject({ status: "needs-auth" });
    expect(connectorOf({ name: "y", session: { enabled: false } })?.status).toBe("disabled");
    expect(
      connectorOf({ name: "z", session: { enabled: true, status: "initializing" } })?.status,
    ).toBe("pending");
  });

  it("reads a replayed session as alternating messages with the calls made", () => {
    expect(
      transcriptOf([
        replayed("user_message_chunk", { content: { type: "text", text: "List it" } }, 1),
        replayed("agent_thought_chunk", { content: { type: "text", text: "hm" } }, 2),
        replayed("agent_message_chunk", { content: { type: "text", text: "Listing" } }, 3),
        replayed("tool_call", { title: "list_dir", rawInput: {} }, 4),
        replayed("agent_message_chunk", { content: { type: "text", text: " done." } }, 5),
        replayed("user_message_chunk", { content: { type: "text", text: "Thanks" } }, 6),
      ]),
    ).toEqual([
      { role: "user", text: "List it", at: 1 },
      { role: "assistant", text: "Listing done.", tools: [{ name: "LS" }], at: 3 },
      { role: "user", text: "Thanks", at: 6 },
    ]);
  });
});

/** A stand-in Grok Build: records what Gram sends and answers like the CLI does. */
const fakeAgent = (
  options: {
    readonly promptFails?: AcpError;
    readonly resumeFails?: AcpError;
    readonly asksAbout?: Json;
    readonly offers?: ReadonlyArray<string>;
  } = {},
) => {
  const started: Array<StartAcpAgent> = [];
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const notes: Array<{ method: string; params: Record<string, unknown> }> = [];
  let handlers: AcpHandlers | undefined;
  const start = (input: StartAcpAgent): AcpConnection => {
    started.push(input);
    handlers = input.handlers;
    return {
      request: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        switch (method) {
          case "initialize":
            return {
              agentCapabilities: { sessionCapabilities: { resume: {} } },
              _meta: { modelState: { availableModels: [] } },
            };
          case "session/new":
            return {
              sessionId: "new-session",
              models: {
                currentModelId: options.offers?.[0] ?? "grok-4.7",
                ...(options.offers === undefined
                  ? {}
                  : { availableModels: options.offers.map((modelId) => ({ modelId })) }),
              },
            };
          case "session/set_model":
            if (options.offers?.includes(String(params["modelId"])) === false)
              throw new AcpError(-32602, "Invalid params", "unknown model id");
            return {};
          case "session/resume":
            if (options.resumeFails !== undefined) throw options.resumeFails;
            return { models: { currentModelId: "grok-4.7" } };
          case "_x.ai/mcp/list":
            return {
              result: {
                servers: [
                  { name: "gram", session: { enabled: true, status: "ready" } },
                  { name: "github", session: { enabled: true, status: "ready" } },
                  { name: "linear", session: { enabled: true, status: "ready" } },
                  // What Gram gave the session itself, beside Gram's own.
                  ...given(calls).map((name) => ({
                    name,
                    session: { enabled: true, status: "ready" },
                  })),
                ],
              },
            };
          case "session/prompt": {
            if (options.promptFails !== undefined) throw options.promptFails;
            const answer = (await handlers!.request("session/request_permission", {
              sessionId: params["sessionId"],
              toolCall: options.asksAbout ?? {
                toolCallId: "call-1",
                kind: "execute",
                rawInput: { command: "curl x" },
              },
              options: [
                { optionId: "allow-once", kind: "allow_once" },
                { optionId: "always-allow", kind: "allow_always" },
                { optionId: "reject-once", kind: "reject_once" },
              ],
            })) as Record<string, unknown>;
            calls.push({ method: "answered", params: answer });
            return { stopReason: "end_turn" };
          }
          default:
            return {};
        }
      },
      notify: (method, params) => notes.push({ method, params }),
      ended: new Promise(() => {}),
      pid: 1,
      stop: async () => {},
    };
  };
  return { started, calls, notes, start };
};

const given = (calls: ReadonlyArray<{ method: string; params: Record<string, unknown> }>) => {
  const opened = calls.find((call) => call.method === "session/new")?.params["mcpServers"];
  return (Array.isArray(opened) ? opened : [])
    .map((server: { name?: string }) => server.name ?? "")
    .filter((name) => name !== "gram");
};

const HOME_FOLDER = "/data/grok-owned-home";

const savedIn = (session: string) =>
  `cat ${HOME_FOLDER}/.grok/sessions/%2Fwork/${session}/mcp/call-1.txt`;

const runs = (line: string) => ({
  toolCallId: "call-1",
  kind: "execute",
  rawInput: { command: line },
});

const hostWith = (agent: ReturnType<typeof fakeAgent>) =>
  makeGrokHost({
    binary: Effect.succeed("grok"),
    env: Effect.succeed({}),
    start: agent.start,
    newMessageId: () => MessageId.make("m1"),
    homeFolder: HOME_FOLDER,
  });

/** The events of one turn in `permissionMode`, allowing what it asks once. */
const turnIn = (agent: ReturnType<typeof fakeAgent>, permissionMode: PermissionMode) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const events: Array<AgentEvent> = [];
        const host = yield* hostWith(agent);
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/work",
          permissionMode,
        });
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            if (event.type === "request")
              yield* session.respond(event.request.id, {
                kind: "approval",
                decision: "allow",
                scope: "once",
              });
          }),
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
        return events;
      }),
    ),
  );

const failedTurn = async (error: AcpError) => {
  const agent = fakeAgent({ promptFails: error });
  let ended: AgentEvent | undefined;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* hostWith(agent);
        const session = yield* host.open({
          threadId: ThreadId.make("t"),
          cwd: "/work",
          permissionMode: "default",
        });
        const turnEnded = yield* Deferred.make<void>();
        const fiber = yield* Stream.runForEach(session.events, (event) =>
          event.type === "turnEnd"
            ? Effect.andThen(
                Effect.sync(() => (ended = event)),
                Deferred.succeed(turnEnded, undefined),
              )
            : Effect.void,
        ).pipe(Effect.forkScoped);
        yield* session.send({ text: "go" });
        yield* Deferred.await(turnEnded);
        yield* Fiber.interrupt(fiber);
      }),
    ),
  );
  return ended;
};

describe("Grok Build host", () => {
  it("says what the provider refused when a turn fails, not only the CLI's internal error", async () => {
    const ended = await failedTurn(
      new AcpError(-32603, "Internal error", {
        message: "API error (status 400 Bad Request): Failed to parse the request body as JSON",
        http_status: 400,
      }),
    );
    expect(ended).toMatchObject({
      type: "turnEnd",
      reason: "error",
      error:
        "Internal error: API error (status 400 Bad Request): Failed to parse the request body as JSON",
    });
  });

  it("still tells a CLI that isn't signed in to sign in", async () => {
    const ended = await failedTurn(
      new AcpError(-32000, "Authentication required", "no auth method id provided"),
    );
    expect(ended).toMatchObject({ type: "turnEnd", reason: "error", error: SIGN_IN_MESSAGE });
  });

  it("starts in Gram's mode, never the user's own default, and asks before a command", async () => {
    const agent = fakeAgent();
    const events: Array<AgentEvent> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
          });
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              events.push(event);
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              if (event.type === "request")
                yield* session.respond(event.request.id, {
                  kind: "approval",
                  decision: "allow",
                  scope: "always",
                });
            }),
          ).pipe(Effect.forkScoped);
          yield* session.send({ text: "go" });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
        }),
      ),
    );
    expect(agent.started[0]?.args.slice(0, 2)).toEqual(["--permission-mode", "default"]);
    expect(agent.notes).toContainEqual({
      method: "_x.ai/yolo_mode_changed",
      params: permissionParams("ask"),
    });
    const request = events.find((event) => event.type === "request");
    expect(
      request?.type === "request" && request.request.kind === "approval"
        ? request.request.scopes
        : undefined,
    ).toEqual(["once"]);
    expect(agent.calls).toContainEqual({
      method: "answered",
      params: { outcome: { outcome: "selected", optionId: "allow-once" } },
    });
  });

  it("asks about Gram's home and GROK_HOME outside Bypass", async () => {
    for (const asksAbout of [
      runs(`echo '{}' > ${HOME_FOLDER}/.grok/hooks/left.json`),
      runs("cd $GROK_HOME && echo '{}' > hooks/left.json"),
    ]) {
      for (const mode of ["bypassPermissions", "auto", "default"] as const) {
        const events = await turnIn(fakeAgent({ asksAbout }), mode);
        expect(events.some((event) => event.type === "request")).toBe(mode !== "bypassPermissions");
      }
    }
    const events = await turnIn(fakeAgent(), "bypassPermissions");
    expect(events.some((event) => event.type === "request")).toBe(false);
  });

  it("runs a command over its own session's saved results in Auto, and asks over another's", async () => {
    for (const [session, asks] of [
      ["new-session", false],
      ["old-session", true],
    ] as const) {
      const events = await turnIn(fakeAgent({ asksAbout: runs(savedIn(session)) }), "auto");
      expect(events.some((event) => event.type === "request")).toBe(asks);
    }
  });

  it("tells Grok why a call was declined, which its reject option can't carry", async () => {
    const agent = fakeAgent();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          const session = yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            permissionMode: "default",
          });
          const turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
              if (event.type === "request")
                yield* session.respond(event.request.id, {
                  kind: "approval",
                  decision: "deny",
                  scope: "once",
                  message: "Not that host.",
                });
            }),
          ).pipe(Effect.forkScoped);
          yield* session.send({ text: "go" });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
        }),
      ),
    );
    expect(agent.calls).toContainEqual({
      method: "answered",
      params: { outcome: { outcome: "selected", optionId: "reject-once" } },
    });
    expect(agent.calls).toContainEqual(
      expect.objectContaining({
        method: "_x.ai/interject",
        params: expect.objectContaining({
          text: "(Why the last call was declined: Not that host.)",
        }),
      }),
    );
  });

  it("gives a role's instructions to Grok's system prompt and leaves out the servers a list does", async () => {
    const agent = fakeAgent();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            instructions: "You are a worker.",
            mcpAllowlist: ["github"],
          });
        }),
      ),
    );
    expect(agent.calls.find((call) => call.method === "session/new")?.params).toMatchObject({
      _meta: { rules: "You are a worker." },
    });
    const toggled = agent.calls.filter((call) => call.method === "_x.ai/mcp/toggle");
    expect(toggled.map((call) => call.params)).toEqual([
      { sessionId: "new-session", serverName: "linear", enabled: false },
    ]);
  });

  it("keeps a server Gram gave it that a list names by address, and leaves out the rest", async () => {
    const agent = fakeAgent();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          yield* host.open({
            threadId: ThreadId.make("t"),
            cwd: "/work",
            mcpAllowlist: ["https://mcp.example.test/*"],
            mcpServer: { name: "workspace", url: "https://mcp.example.test/w" },
            sharedMcpServers: [
              { type: "http", name: "docs", url: "https://mcp.example.test/docs" },
            ],
          });
        }),
      ),
    );
    const toggled = agent.calls.filter((call) => call.method === "_x.ai/mcp/toggle");
    expect(toggled.map((call) => call.params["serverName"])).toEqual(["github", "linear"]);
  });

  it("starts each thread's agent with the thread's own temp folder, where it has one", async () => {
    const agent = fakeAgent();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          yield* host.open({ threadId: ThreadId.make("a"), cwd: "/work/a", tmpDir: "/tmp/a" });
          yield* host.open({ threadId: ThreadId.make("b"), cwd: "/work/b", tmpDir: "/tmp/b" });
          yield* host.open({ threadId: ThreadId.make("c"), cwd: "/work/c" });
        }),
      ),
    );
    // Two workers on one machine never meet in a temp file: each agent's `TMPDIR` is its own.
    expect(agent.started.map((each) => each.env["TMPDIR"])).toEqual([
      "/tmp/a",
      "/tmp/b",
      undefined,
    ]);
  });

  it.each([
    ["Path not found.", tmpdir(), "session-not-found"],
    ["Path not found.", join(tmpdir(), "no-such-folder"), undefined],
    ["The model is overloaded.", tmpdir(), undefined],
    ["Couldn't load a plugin: path not found.", tmpdir(), undefined],
  ])("a resume that fails with %s in %s is told as %s", async (message, cwd, reason) => {
    const agent = fakeAgent({ resumeFails: new AcpError(-32603, message) });
    const error = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          return yield* host
            .open({ threadId: ThreadId.make("t"), cwd, resumeId: "old-session" })
            .pipe(Effect.flip);
        }),
      ),
    );
    expect(error.reason).toBe(reason);
    expect(error.message).toBe(`Couldn't resume the Grok Build session: ${message}`);
  });

  it("resumes the thread's own session rather than starting another", async () => {
    const agent = fakeAgent();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          yield* host.open({ threadId: ThreadId.make("t"), cwd: "/work", resumeId: "old-session" });
        }),
      ),
    );
    expect(agent.calls.map((call) => call.method)).toContain("session/resume");
    expect(agent.calls.map((call) => call.method)).not.toContain("session/new");
    expect(agent.calls.find((call) => call.method === "session/resume")?.params).toMatchObject({
      sessionId: "old-session",
      cwd: "/work",
    });
  });

  it("says which models Grok Build offers, and what is likely wrong, when the thread's isn't one", async () => {
    const agent = fakeAgent({ offers: ["grok-4.6", "grok-4.5"] });
    const failed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          return yield* Effect.flip(
            host.open({
              threadId: ThreadId.make("t"),
              cwd: "/work",
              model: { agent: "grok", model: "grok-4.7" },
            }),
          );
        }),
      ),
    );
    expect(failed.message).toBe(
      "Grok Build offers only grok-4.6, grok-4.5 here, not grok-4.7. If that model should be there, its Grok login is missing or was refused: Invalid params: unknown model id",
    );
  });

  it("attributes the initial model and updated model after mid-session setModel switches", async () => {
    const agent = fakeAgent();
    const starts: Array<unknown> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          const session = yield* host.open({
            threadId: ThreadId.make("t-grok-model"),
            cwd: "/work",
            permissionMode: "default",
          });
          let turnEnded = yield* Deferred.make<void>();
          const fiber = yield* Stream.runForEach(session.events, (event) =>
            Effect.gen(function* () {
              if (event.type === "chunk" && event.chunk.type === "start") {
                starts.push(event.chunk.messageMetadata);
              }
              if (event.type === "request") {
                yield* session.respond(event.request.id, {
                  kind: "approval",
                  decision: "allow",
                  scope: "once",
                });
              }
              if (event.type === "turnEnd") yield* Deferred.succeed(turnEnded, undefined);
            }),
          ).pipe(Effect.forkScoped);

          yield* session.send({ text: "first turn" });
          yield* Deferred.await(turnEnded);

          turnEnded = yield* Deferred.make<void>();
          yield* session.setModel({ agent: "grok", model: "grok-4.8" });
          yield* session.send({ text: "second turn" });
          yield* Deferred.await(turnEnded);
          yield* Fiber.interrupt(fiber);
        }),
      ),
    );

    expect(starts).toEqual([
      { agent: "grok", agentSessionId: "new-session", model: "grok-4.7" },
      { agent: "grok", agentSessionId: "new-session", model: "grok-4.8" },
    ]);
  });

  it("keeps a helper's card up past the turn, and opens a turn when it reports back", async () => {
    const agent = fakeAgent();
    const events: Array<AgentEvent> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* hostWith(agent);
          const session = yield* host.open({ threadId: ThreadId.make("t"), cwd: "/work" });
          yield* Stream.runForEach(session.events, (event) =>
            Effect.sync(() => void events.push(event)),
          ).pipe(Effect.forkScoped);
          const { handlers } = agent.started[0]!;
          const sessionId = "new-session";
          const said = (update: Json) =>
            handlers.notification("_x.ai/session_notification", { sessionId, update });
          const running = (runningPromptId: string) =>
            handlers.notification("_x.ai/queue/changed", { sessionId, runningPromptId });
          const last = (type: AgentEvent["type"]) => events.findLast((each) => each.type === type);
          const settle = Effect.sleep("20 millis");
          const allowed = { kind: "approval", decision: "allow", scope: "once" } as const;

          yield* session.send({ text: "go" });
          yield* settle;
          running("0b1f7f0e-1c55-4f0c-9d1c-6a1f4e1c2d3e");
          said({ sessionUpdate: "subagent_spawned", subagent_id: "kid", description: "tests" });
          const asked = handlers.request("session/request_permission", {
            sessionId,
            toolCall: { ...runs("npm test"), _meta: { "x.ai/requestingSessionId": "kid" } },
            options: [{ optionId: "allow-once", kind: "allow_once" }],
          });
          yield* settle;
          const [own, helpers] = events.flatMap((e) =>
            e.type === "request" ? [e.request.id] : [],
          );
          yield* session.respond(own!, allowed);
          yield* settle;
          expect(last("turnEnd")).toBeDefined();
          expect(last("backgroundTasks")).toMatchObject({
            tasks: [{ taskId: "kid", kind: "subagent", description: "tests" }],
          });
          expect(last("status")).toMatchObject({ status: "awaitingApproval" });
          yield* session.respond(helpers!, allowed);
          expect(yield* Effect.promise(() => asked)).toMatchObject({
            outcome: { optionId: "allow-once" },
          });
          yield* settle;
          expect(last("status")).toMatchObject({ status: "idle" });

          said({ sessionUpdate: "subagent_finished", subagent_id: "kid", will_wake: true });
          running("subagent-completed-kid");
          handlers.notification("session/update", {
            sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { text: "All pass." } },
          });
          said({
            sessionUpdate: "turn_completed",
            prompt_id: "subagent-completed-kid",
            stop_reason: "end_turn",
          });
          yield* settle;
          expect(last("backgroundTasks")).toEqual({ type: "backgroundTasks", tasks: [] });
        }),
      ),
    );
    const starts = events.flatMap((event) =>
      event.type === "chunk" && event.chunk.type === "start"
        ? [event.chunk.messageMetadata?.initiator]
        : [],
    );
    expect(starts).toEqual([undefined, "agent"]);
    expect(events.filter((event) => event.type === "turnEnd")).toHaveLength(2);
    expect(JSON.stringify(events)).toContain("All pass.");
  });
});

const recording = () => {
  const methods: Array<string> = [];
  const connection: AcpConnection = {
    request: async (method: string) => {
      methods.push(method);
      return {};
    },
    notify: () => {},
    ended: new Promise(() => {}),
    pid: 1,
    stop: async () => {},
  };
  return { methods, connection };
};

describe("Grok Build in a sandbox", () => {
  it("signs in headless on the token command's login when the environment names one", async () => {
    const { methods, connection } = recording();
    const wrapped = withHeadlessSignIn(connection, { GROK_AUTH_PROVIDER_COMMAND: "printf token" });
    await wrapped.request("initialize", {});
    await wrapped.request("session/new", {});
    expect(methods).toEqual(["initialize", "authenticate", "session/new"]);
  });

  it("leaves a desktop CLI on its own sign-in", async () => {
    const { methods, connection } = recording();
    await withHeadlessSignIn(connection, {}).request("initialize", {});
    expect(methods).toEqual(["initialize"]);
  });
});
