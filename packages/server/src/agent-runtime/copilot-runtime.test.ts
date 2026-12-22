import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { ProcSpawnError, type ProcShape } from "@gram/git";
import {
  COPILOT_RUNTIME_VERSION as AGENTS_RUNTIME,
  COPILOT_SDK_VERSION,
} from "@gram/agents/copilot";
import { afterEach, describe, expect, it } from "vitest";

import {
  COPILOT_RUNTIME_PACKAGES,
  COPILOT_RUNTIME_SDK_VERSION,
  COPILOT_RUNTIME_VERSION,
  copilotEntrypoint,
  copilotNpmDownloader,
  copilotPlatform,
  linuxLibc,
  ensureCopilotRuntime,
  installedCopilotRuntime,
  leaseInstalledCopilotRuntime,
  smokeCopilotRuntime,
  withheldFromCopilotFetch,
  type CopilotRuntimeDeps,
} from "./copilot-runtime.ts";
import {
  INSTALL_LOCK,
  linuxMounts,
  macMounts,
  storeFilesystemProblem,
  withInstallLock,
  type Mount,
} from "./copilot-tree.ts";
import { RELEASE_AGE_MS } from "./gate.ts";
import { makeRuntimeStore, type RuntimeStore } from "./store.ts";
import { tarGz, type Entry } from "./tar.testing.ts";
import type { Downloader } from "./transaction.ts";

const PLATFORM = "darwin-arm64";
const PUBLISHED = Math.max(...COPILOT_RUNTIME_PACKAGES.map((each) => Date.parse(each.publishedAt)));
const NOW = PUBLISHED + 2 * RELEASE_AGE_MS;
const integrityOf = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

let dir: string;
const children: Array<ChildProcess> = [];
afterEach(() => {
  for (const each of children.splice(0)) each.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});

/** Another Gram process (`copilot-tree-child.testing.ts`), resolved `held` once it holds `target`. */
const child = (mode: "hold-install" | "hold-in-use", target: string) => {
  const script = join(import.meta.dirname, "copilot-tree-child.testing.ts");
  const spawned = spawn(process.execPath, [script, mode, target], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(spawned);
  const held = new Promise<void>((resolve, reject) => {
    spawned.stdout.on("data", (bytes: Buffer) => {
      if (bytes.toString("utf8").includes("held")) resolve();
    });
    spawned.once("exit", (code) => reject(new Error(`the other process ended (${code})`)));
  });
  return { process: spawned, held };
};

/** Each of `count` processes takes the install lock at once and holds it for `holdMs`. */
const contend = async (store: string, count: number, holdMs: number) => {
  const script = join(import.meta.dirname, "copilot-tree-child.testing.ts");
  const log = join(store, "log");
  await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((ended) =>
          spawn(process.execPath, [script, "install", store, log, String(holdMs)], {
            stdio: "inherit",
          }).once("exit", ended),
        ),
    ),
  );
  return readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ")[0]);
};

/** A Copilot platform package as npm packs it: `package/`, its manifest and the runtime. */
const copilotPackage = (manifest: Record<string, unknown> = {}, extra: Array<Entry> = []) =>
  tarGz(
    [
      {
        name: "package.json",
        body: JSON.stringify({
          name: `@microsoft/copilot-sdk-${PLATFORM}`,
          version: COPILOT_RUNTIME_SDK_VERSION,
          ...manifest,
        }),
      },
      { name: copilotEntrypoint(PLATFORM), body: "runtime", mode: 0o755 },
      { name: "ripgrep/bin/rg", body: "rg", mode: 0o755 },
      ...extra,
    ].map((entry) => ({ ...entry, name: `package/${entry.name}` })),
  );

/** `deps` serving `bytes` as the package, pinned to `integrity` (the bytes' own by default). */
const world = (
  bytes: Buffer,
  options: {
    integrity?: string;
    reported?: string;
    smoke?: string;
    now?: number;
    /** Runs inside the fetch, before it returns. */
    during?: () => Promise<void>;
  } = {},
) => {
  dir = mkdtempSync(join(tmpdir(), "gram-copilot-runtime-"));
  const store = makeRuntimeStore(join(dir, "agents"), "copilot");
  const fetches: Array<string> = [];
  const smoked: Array<string> = [];
  const downloader: Downloader = {
    fetch: (artifact, into) =>
      Effect.promise(async () => {
        fetches.push(`${artifact.npm.package}@${artifact.npm.version}`);
        await options.during?.();
        const path = join(into, "package.tgz");
        await writeFile(path, bytes);
        return { path, integrity: options.reported ?? integrityOf(bytes) };
      }),
  };
  const pins = COPILOT_RUNTIME_PACKAGES.map((each) =>
    each.platform === PLATFORM
      ? { ...each, npm: { ...each.npm, integrity: options.integrity ?? integrityOf(bytes) } }
      : each,
  );
  const deps: CopilotRuntimeDeps = {
    store,
    downloader,
    smoke: (executable, version) => {
      smoked.push(executable);
      return options.smoke === undefined
        ? Effect.void
        : Effect.fail({ message: `${options.smoke} (${version})` });
    },
    platform: PLATFORM,
    now: () => options.now ?? NOW,
  };
  return { deps, store, fetches, smoked, pins };
};

const ensure = (deps: CopilotRuntimeDeps, pins: typeof COPILOT_RUNTIME_PACKAGES) =>
  Effect.runPromiseExit(ensureCopilotRuntime(deps, pins));

describe("fetching Copilot's runtime", () => {
  it("installs the pinned package once, verified and smoke-tested, then reuses it", async () => {
    const { deps, store, fetches, smoked, pins } = world(copilotPackage());
    const first = await ensure(deps, pins);
    const path = Exit.isSuccess(first) ? first.value : "";
    expect(path.startsWith(store.versionDir(`${COPILOT_RUNTIME_VERSION}-${PLATFORM}`))).toBe(true);
    expect(path.endsWith(copilotEntrypoint(PLATFORM))).toBe(true);
    expect(fetches).toEqual([`@microsoft/copilot-sdk-${PLATFORM}@${COPILOT_RUNTIME_SDK_VERSION}`]);
    expect(smoked).toEqual([path]);
    expect(existsSync(join(path, "../../../ripgrep/bin/rg"))).toBe(true);
    expect(await ensure(deps, pins)).toEqual(Exit.succeed(path));
    expect(fetches).toHaveLength(1);
  });

  it("clears what an install that died left: its staging and an unrenamed selection", async () => {
    const { deps, store, pins } = world(copilotPackage());
    mkdirSync(join(store.stagingDir, "dead"), { recursive: true });
    writeFileSync(join(store.dir, ".active-dead.json"), "{");
    expect(Exit.isSuccess(await ensure(deps, pins))).toBe(true);
    expect(readdirSync(store.dir).filter((name) => name.startsWith(".active-"))).toEqual([]);
    expect(readdirSync(store.stagingDir)).toEqual([]);
  });

  it("fetches it again once any file of the package changes, not only the launcher", async () => {
    const tampering: ReadonlyArray<(path: string) => void> = [
      (exe) => writeFileSync(exe, "tampered"),
      (exe) => writeFileSync(join(exe, "../runtime.node"), "a native runtime swapped in"),
      (exe) => rmSync(join(exe, "../../../ripgrep/bin/rg")),
      (exe) => writeFileSync(join(exe, "../../../builtin-extra.js"), "added"),
      (exe) => chmodSync(join(exe, "../../../package.json"), 0o755),
    ];
    for (const tamper of tampering) {
      const { deps, fetches, pins } = world(
        copilotPackage({}, [{ name: `prebuilds/${PLATFORM}/runtime.node`, body: "native" }]),
      );
      const path = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
      expect(await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM))).toBe(path);
      tamper(path);
      expect(
        await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM)),
      ).toBeUndefined();
      expect(Exit.isSuccess(await ensure(deps, pins))).toBe(true);
      expect(fetches).toHaveLength(2);
      rmSync(dir, { recursive: true, force: true });
    }
    dir = mkdtempSync(join(tmpdir(), "gram-copilot-runtime-"));
  });

  it("hashes again after a same-size write whose time was set back, or a new hard link", async () => {
    const { deps, pins } = world(
      copilotPackage({}, [{ name: `prebuilds/${PLATFORM}/runtime.node`, body: "native" }]),
    );
    const path = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    const native = join(path, "../runtime.node");
    expect(await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM))).toBe(path);
    const { atime, mtime } = statSync(native);
    writeFileSync(native, "NATIVE");
    utimesSync(native, atime, mtime);
    expect(await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM))).toBeUndefined();
    writeFileSync(native, "native");
    utimesSync(native, atime, mtime);
    expect(await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM))).toBe(path);
    linkSync(native, join(dir, "outside-name"));
    writeFileSync(join(dir, "outside-name"), "NATIVE");
    utimesSync(native, atime, mtime);
    expect(await Effect.runPromise(installedCopilotRuntime(deps.store, PLATFORM))).toBeUndefined();
  });

  it("reuses no runtime of another platform", async () => {
    const { deps, pins } = world(copilotPackage());
    await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    expect(
      await Effect.runPromise(installedCopilotRuntime(deps.store, "darwin-x64")),
    ).toBeUndefined();
  });

  it("installs once for two callers at once, and keeps the tree the first selected", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { deps, fetches, pins } = world(copilotPackage(), { during: () => held });
    const a = ensure(deps, pins);
    const b = ensure(deps, pins);
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(fetches).toHaveLength(1);
    expect(second).toEqual(first);
    expect(Exit.isSuccess(first) && existsSync(first.value)).toBe(true);
  });

  it("takes a planted empty lock file like any other: it holds nothing", async () => {
    const { deps, store, pins } = world(copilotPackage());
    mkdirSync(store.dir, { recursive: true });
    writeFileSync(join(store.dir, INSTALL_LOCK), "");
    expect(Exit.isSuccess(await ensure(deps, pins))).toBe(true);
  });

  it("waits for another Gram process's install, and goes on the moment that process ends", async () => {
    let otherEndedFirst: boolean | undefined;
    let other: ReturnType<typeof child> | undefined;
    const { deps, store, fetches, pins } = world(copilotPackage(), {
      during: async () => {
        otherEndedFirst = other?.process.exitCode !== null || other.process.signalCode !== null;
      },
    });
    mkdirSync(store.dir, { recursive: true });
    other = child("hold-install", store.dir);
    await other.held;
    const install = ensure(deps, pins);
    other.process.kill("SIGKILL");
    expect(Exit.isSuccess(await install)).toBe(true);
    expect(fetches).toHaveLength(1);
    expect(otherEndedFirst).toBe(true);
  });

  it("removes no tree while a session in another Gram process runs from the store", async () => {
    const { deps, store, pins } = world(copilotPackage());
    const first = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    const other = child("hold-in-use", store.dir);
    await other.held;
    for (let round = 0; round < 3; round++) {
      const path = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
      writeFileSync(join(path, "../runtime.node"), `damaged ${round}`);
    }
    expect(existsSync(first)).toBe(true);
    other.process.kill("SIGKILL");
    await new Promise((ended) => other.process.once("exit", ended));
    const last = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    expect(existsSync(first)).toBe(false);
    expect(readdirSync(join(last, "../../../.."))).toHaveLength(1);
  });

  it("removes no tree while a session in this process runs from the store", async () => {
    const { deps, pins } = world(copilotPackage());
    const trees: Array<string> = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          for (let round = 0; round < 3; round++) {
            const path = yield* ensureCopilotRuntime(deps, pins);
            trees.push(path);
            if (round === 0)
              expect(yield* leaseInstalledCopilotRuntime(deps.store, PLATFORM)).toBe(path);
            writeFileSync(join(path, "../runtime.node"), `damaged ${round}`);
          }
          expect(existsSync(trees[0]!)).toBe(true);
        }),
      ),
    );
    expect(new Set(trees).size).toBe(3);
    await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    expect(existsSync(trees[0]!)).toBe(false);
  });

  it("holds nothing when it finds no runtime to lease, so a later install can prune", async () => {
    const { deps, pins } = world(copilotPackage());
    const first = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          expect(yield* leaseInstalledCopilotRuntime(deps.store, "darwin-x64")).toBeUndefined();
          writeFileSync(join(first, "../runtime.node"), "damaged");
          yield* ensureCopilotRuntime(deps, pins);
          expect(existsSync(first)).toBe(false);
        }),
      ),
    );
  });

  it("holds the install lock, after a cancel, until its selection is written", async () => {
    const { deps, store, pins } = world(copilotPackage());
    const log = join(dir, "order.log");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let writing!: () => void;
    const writeStarted = new Promise<void>((resolve) => (writing = resolve));
    const gated: RuntimeStore = {
      ...store,
      writeActive: async (record) => {
        writing();
        await gate;
        await store.writeActive(record);
        appendFileSync(log, "published\n");
      },
    };
    const script = join(import.meta.dirname, "copilot-tree-child.testing.ts");
    let exited: Promise<unknown> = Promise.resolve();
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const install = yield* Effect.forkScoped(
            ensureCopilotRuntime({ ...deps, store: gated }, pins),
          );
          yield* Effect.promise(() => writeStarted);
          const cancelled = yield* Effect.forkScoped(Fiber.interrupt(install));
          const other = spawn(process.execPath, [script, "install", store.dir, log, "0"], {
            stdio: ["ignore", "pipe", "inherit"],
          });
          children.push(other);
          exited = new Promise((ended) => other.once("exit", ended));
          yield* Effect.promise(() =>
            Promise.race([
              exited,
              new Promise<void>((resolve) =>
                other.stdout.on("data", (bytes: Buffer) => {
                  if (bytes.toString("utf8").includes("waiting")) resolve();
                }),
              ),
            ]),
          );
          release();
          yield* Fiber.join(cancelled);
        }),
      ),
    );
    await exited;
    const order = readFileSync(log, "utf8").trim().split("\n");
    expect(order.map((line) => line.split(" ")[0])).toEqual(["published", "entered", "left"]);
    const found = await Effect.runPromise(installedCopilotRuntime(store, PLATFORM));
    expect(found !== undefined && existsSync(found)).toBe(true);
  });

  it("stops waiting for another Gram's install the moment it is cancelled", async () => {
    const { store } = world(copilotPackage());
    mkdirSync(store.dir, { recursive: true });
    const other = child("hold-install", store.dir);
    await other.held;
    let saidWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => (saidWaiting = resolve));
    const ran: Array<string> = [];
    const stopped = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const waiter = yield* Effect.forkScoped(
            withInstallLock(
              store.dir,
              Effect.sync(() => ran.push("ran")),
              {
                waiting: saidWaiting,
              },
            ),
          );
          yield* Effect.promise(() => waiting);
          return yield* Fiber.interrupt(waiter).pipe(Effect.timeoutOption(2_000));
        }),
      ),
    );
    expect(Option.isSome(stopped)).toBe(true);
    expect(ran).toEqual([]);
  });

  it("says why when it can't hold the store for a session, not that nothing is set up", async () => {
    const { deps, pins } = world(copilotPackage());
    await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    writeFileSync(
      join(deps.store.dir, "in-use.lock"),
      "not a database at all, as an old lock would be",
    );
    const leased = await Effect.runPromiseExit(
      Effect.scoped(leaseInstalledCopilotRuntime(deps.store, PLATFORM)),
    );
    expect(Exit.isFailure(leased) && String(leased.cause)).toMatch(/StoreLockFailed/);
  });

  it("refuses to install on a store whose filesystem can't be trusted to lock", async () => {
    const { deps, fetches, pins } = world(copilotPackage());
    const exit = await ensure({ ...deps, filesystemProblem: () => "on a smbfs filesystem" }, pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/unlockable-store|smbfs/);
    expect(fetches).toEqual([]);
  });

  it("refuses a package whose bytes aren't the pinned ones, whatever the registry says", async () => {
    const pinnedElsewhere = integrityOf(Buffer.from("the pinned package"));
    const lied = world(copilotPackage(), { integrity: pinnedElsewhere, reported: pinnedElsewhere });
    const exit = await ensure(lied.deps, lied.pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/download's SHA-512 doesn't match/);
    expect(await lied.store.readActive()).toEqual({});
  });

  it("refuses a package the registry gives another integrity for", async () => {
    const other = integrityOf(Buffer.from("another release"));
    const { deps, store, pins } = world(copilotPackage(), { reported: other });
    const exit = await ensure(deps, pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/registry's integrity/);
    expect(await store.readActive()).toEqual({});
  });

  it("refuses a package that is another one or another version", async () => {
    for (const manifest of [{ version: "2.0.9" }, { name: "@someone/else" }]) {
      const { deps, store, smoked, pins } = world(copilotPackage(manifest));
      const exit = await ensure(deps, pins);
      expect(Exit.isFailure(exit) && String(exit.cause)).toContain(
        `not @microsoft/copilot-sdk-darwin-arm64@${COPILOT_RUNTIME_SDK_VERSION}`,
      );
      expect(smoked).toEqual([]);
      expect(await store.readActive()).toEqual({});
      rmSync(dir, { recursive: true, force: true });
    }
    dir = mkdtempSync(join(tmpdir(), "gram-copilot-runtime-"));
  });

  it("refuses a package that tries to write outside its folder", async () => {
    const { deps, store, pins } = world(copilotPackage({}, [{ name: "../../escape", body: "x" }]));
    const exit = await ensure(deps, pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/holds something it shouldn't/);
    expect(await store.readActive()).toEqual({});
  });

  it("drops a package whose runtime fails its smoke test", async () => {
    const { deps, store, pins } = world(copilotPackage(), { smoke: "it exited" });
    const exit = await ensure(deps, pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toContain(
      `it exited (${COPILOT_RUNTIME_VERSION})`,
    );
    expect(await store.readActive()).toEqual({});
    expect(readdirSync(store.versionDir(`${COPILOT_RUNTIME_VERSION}-${PLATFORM}`))).toEqual([]);
  });

  it("holds a release back for 24 hours, and fetches nothing for an unknown platform", async () => {
    const early = world(copilotPackage(), { now: PUBLISHED + RELEASE_AGE_MS / 2 });
    const exit = await ensure(early.deps, early.pins);
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/releases wait at least 24 hours/);
    expect(early.fetches).toEqual([]);
    const elsewhere = world(copilotPackage());
    const none = await ensure({ ...elsewhere.deps, platform: undefined }, elsewhere.pins);
    expect(Exit.isFailure(none) && String(none.cause)).toMatch(
      /no Copilot runtime for this machine/,
    );
    expect(copilotPlatform("aix", "ppc64")).toBeUndefined();
    expect(copilotPlatform("darwin", "arm64")).toBe("darwin-arm64");
  });

  it("fetches musl Linux its own package, whose runtime starts there, not glibc's", () => {
    expect(copilotPlatform("linux", "x64", onMusl)).toBe("linuxmusl-x64");
    expect(copilotPlatform("linux", "arm64", onMusl)).toBe("linuxmusl-arm64");
    expect(copilotPlatform("linux", "x64", onGlibc)).toBe("linux-x64");
    expect(copilotPlatform("darwin", "arm64", onMusl)).toBe("darwin-arm64");
    expect(copilotEntrypoint("linuxmusl-arm64")).toBe("prebuilds/linuxmusl-arm64/copilot-runtime");
  });

  it("goes by the C library this process runs on, not by which loaders are installed", () => {
    expect(linuxLibc("x64", { glibcRuntime: "2.39", lib: ["ld-musl-x86_64.so.1"] })).toBe("glibc");
    expect(linuxLibc("x64", { glibcRuntime: undefined, lib: ["ld-musl-x86_64.so.1"] })).toBe(
      "musl",
    );
    expect(
      linuxLibc("x64", { glibcRuntime: undefined, lib: ["ld-musl-aarch64.so.1"] }),
    ).toBeUndefined();
    expect(linuxLibc("arm64", { glibcRuntime: undefined, lib: [] })).toBeUndefined();
    expect(copilotPlatform("linux", "x64", onNeither)).toBeUndefined();
  });

  it.skipIf(process.platform !== "linux")("picks what this Linux process runs on", () => {
    const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
    const libc = report.header?.glibcVersionRuntime === undefined ? "linuxmusl" : "linux";
    expect(copilotPlatform()).toBe(`${libc}-${process.arch}`);
  });
});

const onMusl = () => ({
  glibcRuntime: undefined,
  lib: ["ld-musl-x86_64.so.1", "ld-musl-aarch64.so.1"],
});
const onGlibc = () => ({ glibcRuntime: "2.39", lib: ["ld-musl-x86_64.so.1"] });
const onNeither = () => ({ glibcRuntime: undefined, lib: [] });

const script = (body: string) => {
  dir = mkdtempSync(join(tmpdir(), "gram-copilot-smoke-test-"));
  const path = join(dir, "runtime");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

describe.skipIf(process.platform === "win32")("the runtime's smoke test", () => {
  it("passes a runtime that reports the pinned version, and fails one that doesn't", async () => {
    const answers = (version: string) =>
      script(
        `head -c 10 >/dev/null; printf '{"jsonrpc":"2.0","id":1,"result":{"version":"${version}"}}'; cat >/dev/null`,
      );
    expect(await Effect.runPromiseExit(smokeCopilotRuntime(answers("1.0.123"), "1.0.123"))).toEqual(
      Exit.void,
    );
    const wrong = await Effect.runPromiseExit(smokeCopilotRuntime(answers("1.0.99"), "1.0.123"));
    expect(Exit.isFailure(wrong) && String(wrong.cause)).toMatch(/reports 1\.0\.99/);
    // It reads before it exits: closing its input under the write fails with EPIPE instead.
    const exits = script("head -c 10 >/dev/null; exit 3");
    const dies = await Effect.runPromiseExit(smokeCopilotRuntime(exits, "1.0.123"));
    expect(Exit.isFailure(dies) && String(dies.cause)).toMatch(/exited \(3\)/);
  });
});

describe("the pins", () => {
  it("are the SDK's own: the version @gram/agents drives, and the integrity bun.lock holds", () => {
    expect(COPILOT_RUNTIME_SDK_VERSION).toBe(COPILOT_SDK_VERSION);
    expect(COPILOT_RUNTIME_VERSION).toBe(AGENTS_RUNTIME);
    const lock = readFileSync(join(import.meta.dirname, "../../../../bun.lock"), "utf8");
    for (const pin of COPILOT_RUNTIME_PACKAGES) {
      const line = lock
        .split("\n")
        .find((each) => each.includes(`"${pin.npm.package}@${pin.npm.version}"`));
      expect(line, pin.platform).toContain(`"${pin.npm.integrity}"`);
    }
  });
});

describe("what npm is given", () => {
  it("is fetched only with npm given none of those sign-ins", async () => {
    const omitted: Array<((name: string) => boolean) | undefined> = [];
    const proc: ProcShape = {
      run: (_bin, _args, options) => {
        omitted.push(options.omitEnv);
        return Effect.fail(new ProcSpawnError({ bin: "npm", message: "no npm here" }));
      },
    };
    const [pin] = COPILOT_RUNTIME_PACKAGES;
    await Effect.runPromiseExit(copilotNpmDownloader(proc).fetch(pin!, tmpdir()));
    expect(omitted).toEqual([withheldFromCopilotFetch]);
  });

  it("holds back the GitHub and Copilot sign-ins, and keeps npm's own settings", () => {
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "COPILOT_GITHUB_TOKEN",
      "GITHUB_COPILOT_API_TOKEN",
      "GH_CONFIG_DIR",
    ])
      expect(withheldFromCopilotFetch(name), name).toBe(true);
    for (const name of ["PATH", "HOME", "NPM_TOKEN", "npm_config_registry", "HTTPS_PROXY"])
      expect(withheldFromCopilotFetch(name), name).toBe(false);
  });
});

describe("the install lock across Gram processes", () => {
  it("lets one process in at a time, each in turn", async () => {
    dir = mkdtempSync(join(tmpdir(), "gram-copilot-lock-"));
    const seen = await contend(dir, 4, 150);
    expect(seen.filter((each) => each === "overlap")).toEqual([]);
    expect(seen.filter((each) => each === "entered")).toHaveLength(4);
    for (let at = 0; at < seen.length; at += 2)
      expect(seen.slice(at, at + 2)).toEqual(["entered", "left"]);
  });
});

const on = (mounts: ReadonlyArray<Mount>) => () => mounts;

describe("which stores Gram installs into", () => {
  const linux = [
    "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw",
    "40 22 0:44 / /home/someone rw,relatime shared:2 - nfs4 server:/home/someone rw",
    "41 22 0:45 / /mnt/with\\040space rw shared:3 - cifs //server/share rw",
  ].join("\n");
  const mac = [
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
    "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)",
    "//someone@server/home on /Users/someone (smbfs, nodev, nosuid, mounted by someone)",
  ].join("\n");

  it("reads Linux's and macOS's mount tables, local or not", () => {
    expect(linuxMounts(linux)).toEqual([
      { mount: "/", type: "ext4", local: true },
      { mount: "/home/someone", type: "nfs4", local: false },
      { mount: "/mnt/with space", type: "cifs", local: false },
    ]);
    expect(linuxMounts("7 1 0:9 / /home/me rw - ecryptfs /home/.ecryptfs rw")).toEqual([
      { mount: "/home/me", type: "ecryptfs", local: true },
    ]);
    expect(macMounts(mac).map((each) => [each.mount, each.local])).toEqual([
      ["/", true],
      ["/System/Volumes/Data", true],
      ["/Users/someone", false],
    ]);
  });

  it("refuses a store on a network filesystem or share, and takes a local one", () => {
    const here = mkdtempSync(join(tmpdir(), "gram-copilot-fs-"));
    dir = here;
    expect(
      storeFilesystemProblem(here, "linux", on([{ mount: "/", type: "nfs4", local: false }])),
    ).toMatch(/nfs4 filesystem/);
    expect(
      storeFilesystemProblem(here, "linux", on([{ mount: "/", type: "ext4", local: true }])),
    ).toBeUndefined();
    expect(storeFilesystemProblem("\\\\server\\share\\Gram", "win32")).toMatch(/network share/);
    expect(storeFilesystemProblem("C:\\Users\\me\\AppData\\Local\\Gram", "win32")).toBeUndefined();
    expect(storeFilesystemProblem(here, "linux", on([]))).toMatch(/can't identify/);
    for (const type of ["ecryptfs", "fuse.gocryptfs", "ntfs3", "fuseblk"])
      expect(
        storeFilesystemProblem(here, "linux", on([{ mount: "/", type, local: true }])),
        type,
      ).toBeUndefined();
    expect(
      storeFilesystemProblem(here, "linux", on([{ mount: "/", type: "fuse.sshfs", local: false }])),
    ).toMatch(/GRAM_DATA_DIR=<a folder on a local disk>/);
  });

  it("finds this machine's own test folder local", () => {
    dir = mkdtempSync(join(tmpdir(), "gram-copilot-fs-"));
    expect(storeFilesystemProblem(dir)).toBeUndefined();
  });
});
