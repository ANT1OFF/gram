import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "@effect/vitest";
import { Proc, ProcLive } from "@gram/git";
import * as Effect from "effect/Effect";
import { listenersAndAbove, openPortsIn, openPortsOn, parseWorkingFolders } from "./open-in.ts";
import { childrenOf, type ProcessRow } from "./pure.ts";
import { liveScan, type PortScan } from "./scan.ts";

const HOST = 100;

/** A sweep of `[pid, ppid, command, ports]` rows. */
const swept = (
  rows: ReadonlyArray<readonly [number, number, string, ReadonlyArray<number>]>,
): PortScan => {
  const processes = new Map<number, ProcessRow>(
    rows.map(([pid, ppid, command]) => [pid, { pid, ppid, command }]),
  );
  return {
    processes,
    children: childrenOf(processes),
    listeners: rows.flatMap(([pid, , , ports]) =>
      ports.map((port) => ({ pid, address: "127.0.0.1", ipv6: false, port })),
    ),
    listening: new Map(rows.filter((row) => row[3].length > 0).map((row) => [row[0], row[3]])),
  };
};

const listener = (pid: number, said: string) => ({
  pid,
  address: said.replace(/^\*.$/, "*"),
  ipv6: said === "*6" || said.includes("::"),
  port: 5000,
});

const named = (command: string) =>
  openPortsIn(
    swept([
      [200, HOST, "claude", []],
      [201, 200, command, [5000]],
    ]),
    new Map([[201, "/w"]]),
    ["/w"],
    { pid: HOST, shells: [] },
  )[0]?.command;

describe("the ports open for a thread's work", () => {
  const scan = swept([
    [1, 0, "init", []],
    [50, 1, "launcher", [3128, 3129]],
    [HOST, 50, "gram-host", [4100]],
    [200, HOST, "claude", [4200]],
    [201, 200, "node /repo/node_modules/.bin/vite --port 5173", [5173]],
    [202, 200, "bash", []],
    [203, 202, "python3 -m http.server 8000", [8000, 80]],
    [300, HOST, "claude", []],
    [301, 300, "node server.js", [3000]],
    [400, 1, "node left-behind.js", [6006]],
    [401, 1, "postgres", [5432]],
    [500, HOST, "zsh", []],
    [501, 500, "bun dev", [4000]],
  ]);
  const host = { pid: HOST, shells: [500] };
  const workingIn = new Map([
    [50, "/work"],
    [HOST, "/work/one"],
    [200, "/work/one"],
    [201, "/work/one/web"],
    [202, "/work/one"],
    [203, "/tmp"],
    [300, "/work/one-more"],
    [301, "/work/one-more"],
    [400, "/work/one"],
    [401, "/var/lib/postgres"],
    [500, "/work/one"],
    [501, "/elsewhere"],
  ]);
  const ports = (folders: ReadonlyArray<string>) =>
    openPortsIn(scan, workingIn, folders, host).map(({ port }) => port);

  it("are what its agent and its terminals started, wherever that went, and what was left behind", () => {
    expect(openPortsIn(scan, workingIn, ["/work/one"], host)).toEqual([
      { port: 4000, host: "127.0.0.1", command: "bun dev" },
      { port: 5173, host: "127.0.0.1", command: "vite" },
      { port: 6006, host: "127.0.0.1", command: "node left-behind.js" },
      { port: 8000, host: "127.0.0.1", command: "python3" },
    ]);
  });

  it("are not another thread's, one whose folder's name only starts the same included", () => {
    expect(ports(["/work/one-more"])).toEqual([3000]);
    expect(ports(["/work/on"])).toEqual([]);
    expect(ports([])).toEqual([]);
  });

  it("are never the host's own, its agents' or its launcher's, even for a folder above them all", () => {
    const all = ports(["/"]);
    expect(all).toContain(5432);
    for (const own of [3128, 3129, 4100, 4200]) expect(all).not.toContain(own);
  });

  it("name what listens by its program, never by what could be a secret", () => {
    expect(named("serve --password hunter2")).toBe("serve");
    expect(named("serve web TOKEN=hunter2 x")).toBe("serve web");
    expect(named("serve postgres://u:pw@h/db")).toBe("serve");
    expect(named(`serve sk-ant-${"a".repeat(40)}`)).not.toContain("aaaa");
  });

  it("are where the thread's own server answers, and left out where another's does", () => {
    const rows = swept([
      [201, 1, "mine", [5000]],
      [401, 1, "theirs", [5000]],
    ]);
    const at = (mine: string, theirs?: string) =>
      openPortsIn(
        {
          ...rows,
          listeners: [
            listener(201, mine),
            ...(theirs === undefined ? [] : [listener(401, theirs)]),
          ],
        },
        new Map([[201, "/w"]]),
        ["/w"],
        host,
      )[0]?.host;
    expect(at("*6")).toBe("localhost");
    expect(at("*4")).toBe("127.0.0.1");
    expect(at("::1")).toBe("::1");
    expect(at("::1", "127.0.0.1")).toBe("::1");
    expect(at("*6", "127.0.0.1")).toBe("::1");
    expect(at("*6", "*4")).toBe("::1");
    expect(at("*4", "*6")).toBe("127.0.0.1");
    expect(at("*4", "127.0.0.1")).toBeUndefined();
    expect(at("127.0.0.1", "*4")).toBe("127.0.0.1");
    expect(at("10.0.0.4")).toBeUndefined();
    expect(at("10.0.0.4", "127.0.0.1")).toBeUndefined();
    expect(at("10.0.0.4", "*6")).toBeUndefined();
  });

  it("read the folders of the listeners and those above them alone", () => {
    expect(new Set(listenersAndAbove(scan, host))).toEqual(
      new Set([200, 201, 202, 203, 300, 301, 400, 401, 500, 501]),
    );
  });

  it("read a folder's accents where lsof has no locale to print them in", () => {
    expect(parseWorkingFolders("p12\nfcwd\nn/x/jos\\xc3\\xa9\np13\nfcwd\nn/x/a\\\\xc3\n")).toEqual(
      new Map([
        [12, "/x/josé"],
        [13, "/x/a\\xc3"],
      ]),
    );
  });

  it("read lsof's working folders, spaces and all", () => {
    expect(parseWorkingFolders("p12\nfcwd\nn/a folder/x\np13\nfcwd\nn/b\n")).toEqual(
      new Map([
        [12, "/a folder/x"],
        [13, "/b"],
      ]),
    );
  });
});

describe.skipIf(process.platform === "win32")("the ports open on this machine", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-open-ports-")));
  const started: ChildProcess[] = [];
  const listeners: number[] = [];
  afterAll(() => {
    for (const pid of listeners) process.kill(pid);
    for (const child of started) child.kill();
    rmSync(dir, { recursive: true, force: true });
  });
  const listen = `const s=require("net").createServer().listen(0,"127.0.0.1",()=>console.log(process.pid+" "+s.address().port))`;

  /** Runs `script` with `NODE` and `LISTEN` set; what the listener in it prints is its pid and port. */
  const start = (cwd: string, script: string) =>
    Effect.promise(
      () =>
        new Promise<{ pid: number; port: number }>((resolve, reject) => {
          const child = spawn("sh", ["-c", script], {
            cwd,
            env: { ...process.env, NODE: process.execPath, LISTEN: listen },
            stdio: ["ignore", "pipe", "inherit"],
          });
          started.push(child);
          child.once("error", reject);
          child.stdout.once("data", (chunk: Buffer) => {
            const [pid, port] = chunk.toString().trim().split(" ").map(Number);
            listeners.push(pid!);
            resolve({ pid: pid!, port: port! });
          });
        }),
    );

  it.live("are found by the folder they work in, through a link, and after their shell ended", () =>
    Effect.gen(function* () {
      const mine = join(dir, "mine");
      const other = join(dir, "other");
      const link = join(dir, "link");
      for (const folder of [mine, other]) mkdirSync(folder);
      symlinkSync(mine, link);
      writeFileSync(join(mine, "keep"), "");
      const agents = yield* start(mine, `(cd / && "$NODE" -e "$LISTEN") & wait`);
      const orphan = yield* start(mine, `"$NODE" -e "$LISTEN" & exit 0`);
      const elsewhere = yield* start(other, `"$NODE" -e "$LISTEN" & wait`);
      const proc = yield* Proc;
      const openPorts = openPortsOn(proc, liveScan.pipe(Effect.provideService(Proc, proc)), () => ({
        pid: process.pid,
        shells: [],
      }));
      const found = (yield* openPorts([link])).map(({ port }) => port);
      expect(found).toContain(agents.port);
      expect(found).toContain(orphan.port);
      expect(found).not.toContain(elsewhere.port);
      expect((yield* openPorts([other])).map(({ port }) => port)).toEqual([elsewhere.port]);
      expect(yield* openPorts([join(dir, "gone")])).toEqual([]);
    }).pipe(Effect.provide(ProcLive)),
  );
});
