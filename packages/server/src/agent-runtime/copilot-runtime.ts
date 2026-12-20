import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStrictlyInside, type ProcShape } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import {
  holdStoreInUse,
  type StoreLockFailed,
  treeDigest,
  treeIntact,
  whileStoreUnused,
  withInstallLock,
} from "./copilot-tree.ts";
import { RELEASE_AGE_MS } from "./gate.ts";
import { hashFile, type RuntimeReceipt, type RuntimeStore } from "./store.ts";
import { npmPackDownloader } from "./npm-pack.ts";
import { extractTarGz, UnsafeArchive } from "./tar.ts";
import { RuntimeInstallFailed, RuntimeRefused, type Downloader } from "./transaction.ts";

/** The Copilot SDK version whose runtime Gram fetches: `@gram/agents`' exact pin. */
export const COPILOT_RUNTIME_SDK_VERSION = "2.0.16";

/** The runtime that SDK ships, as it reports its own version. */
export const COPILOT_RUNTIME_VERSION = "1.0.129";

/** One platform's runtime package, by npm coordinates and the registry's integrity for it. */
export interface CopilotRuntimePackage {
  readonly platform: string;
  readonly npm: { readonly package: string; readonly version: string; readonly integrity: string };
  /**
   * When the registry published it, ISO 8601: nothing installs it within `RELEASE_AGE_MS`. Typed
   * in with the pin; what really keeps a too-new pin out is Bun's `minimumReleaseAge` at the time
   * the pin enters `bun.lock`, which the pins test ties these to.
   */
  readonly publishedAt: string;
}

const pinned = (
  platform: string,
  integrity: string,
  publishedAt: string,
): CopilotRuntimePackage => ({
  platform,
  npm: {
    package: `@microsoft/copilot-sdk-${platform}`,
    version: COPILOT_RUNTIME_SDK_VERSION,
    integrity,
  },
  publishedAt,
});

/** Each platform's package, as `bun.lock` and the registry pin it for the SDK's version. */
export const COPILOT_RUNTIME_PACKAGES: ReadonlyArray<CopilotRuntimePackage> = [
  pinned(
    "darwin-arm64",
    "sha512-u4HI+WyZCZh80S/hYpiTzsBZ0yzkjFEz2vhLcCJIYHVZDcJ8QkMmEFlCFnBT5byGc0VctrPBr9wzc3pGBpv4nQ==",
    "2026-12-18T16:43:55.761Z",
  ),
  pinned(
    "darwin-x64",
    "sha512-yStb+HwFXHv8p9zAQVKC0wd4syI/7MeKbwxqYUeDffP1wTIN95Q7STb7nJoD3YMsqwPKH+tvEpSIr1H2PrDssQ==",
    "2026-12-18T16:44:20.162Z",
  ),
  pinned(
    "linux-arm64",
    "sha512-PziGp6fVYlRs9Ab76Ct8zP41QsIdu6IQK+0CVMKEahCSVMG5zwnGgDIFv5RkvzTiWfkk2w3UjGQ6OZBZ9lufgw==",
    "2026-12-18T16:43:47.065Z",
  ),
  pinned(
    "linux-x64",
    "sha512-GOMrPzcwbcKgehRsRuCJXEU1YnMLvYC2RWq9ZYOFnXg2kur0cAkv2uH8a6jRvnOy9Ot3qXiima+gkloNUDARXw==",
    "2026-12-18T16:48:00.029Z",
  ),
  pinned(
    "linuxmusl-arm64",
    "sha512-07KjdJHM4VDEQrVIz5IkYaMdVT2N2UUe/xNv8kRaIGKRDxFNDcVlhSL8uXbiCNhJSCgmQ1HRaxKe00N3ZHql7w==",
    "2026-12-18T16:45:22.137Z",
  ),
  pinned(
    "linuxmusl-x64",
    "sha512-6eEo/cs9Rlgj3mam9BMoC8QfjPaezFAnRdJCz7J6+Y6hthzhxJ8uGCuIPDLMjrAw4PPFSNaTGwFJ0IG3Yeq6+g==",
    "2026-12-18T16:46:44.430Z",
  ),
  pinned(
    "win32-arm64",
    "sha512-eS8Zv77URHDB0FncokuCX55U6VKfYxI+QtSS6GDN4Gn53vk43wwGMKlsbaFRRNv3jr7porKR6wM5K8kaHoEiXg==",
    "2026-12-18T16:47:00.152Z",
  ),
  pinned(
    "win32-x64",
    "sha512-ulFSaRYoaG9iyr80msxvPCkKej4k70KT1eIhuwKYMxiX9RDHI4RaK/M4Wb+JGJVAXOiSZItGe01/+1qYnMevsw==",
    "2026-12-18T16:45:14.704Z",
  ),
];

/** What says which C library this Linux process runs on. */
export interface LinuxLibcFacts {
  /** The glibc version this process runs on, from its own process report; absent on musl. */
  readonly glibcRuntime: string | undefined;
  /** The names in `/lib`, where musl keeps its loader. */
  readonly lib: ReadonlyArray<string>;
}

const MUSL_LOADER: Readonly<Record<string, string>> = {
  x64: "ld-musl-x86_64.so.1",
  arm64: "ld-musl-aarch64.so.1",
};

/**
 * The C library this Linux process runs on, decided as the Copilot SDK, npm and Bun decide it: glibc
 * when the process report names a glibc version, else musl when this architecture's musl loader is
 * in `/lib`, else `undefined` (Gram fetches nothing). A musl loader alone doesn't make a glibc
 * desktop musl: Debian, Ubuntu and Arch install one with their `musl` package.
 */
export const linuxLibc = (arch: string, facts: LinuxLibcFacts): "glibc" | "musl" | undefined => {
  if (facts.glibcRuntime !== undefined) return "glibc";
  const loader = MUSL_LOADER[arch];
  return loader !== undefined && facts.lib.includes(loader) ? "musl" : undefined;
};

const processLibcFacts = (): LinuxLibcFacts => {
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
  let lib: ReadonlyArray<string> = [];
  try {
    lib = readdirSync("/lib");
  } catch {
    lib = [];
  }
  return { glibcRuntime: report.header?.glibcVersionRuntime, lib };
};

/** This machine's Copilot platform, or `undefined` where Gram fetches none. */
export const copilotPlatform = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libcFacts: () => LinuxLibcFacts = processLibcFacts,
): string | undefined => {
  const libc = platform === "linux" ? linuxLibc(arch, libcFacts()) : undefined;
  if (platform === "linux" && libc === undefined) return undefined;
  const name = libc === "musl" ? `linuxmusl-${arch}` : `${platform}-${arch}`;
  return COPILOT_RUNTIME_PACKAGES.some((each) => each.platform === name) ? name : undefined;
};

/** The executable inside an unpacked package, relative to its root: a launcher that loads `runtime.node` beside it. */
export const copilotEntrypoint = (platform: string): string =>
  `prebuilds/${platform}/${platform.startsWith("win32-") ? "copilot-runtime.exe" : "copilot-runtime"}`;

const UNPACK_LIMITS = { maxEntries: 5_000, maxBytes: 1024 * 1024 * 1024 };
const SMOKE_MS = 30_000;
const SMOKE_EXIT_MS = 5_000;
const SMOKE_OUTPUT_MAX = 64 * 1024;

const fail = (step: RuntimeInstallFailed["step"], message: string) =>
  new RuntimeInstallFailed({ step, message });

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

const smokeEnv = (home: string): Record<string, string> => ({
  PATH: process.env["PATH"] ?? "",
  HOME: home,
  COPILOT_HOME: join(home, "copilot"),
  GH_CONFIG_DIR: join(home, "gh"),
  COPILOT_DISABLE_KEYTAR: "1",
  ...(process.platform === "win32"
    ? {
        SystemRoot: process.env["SystemRoot"] ?? "C:\\Windows",
        USERPROFILE: home,
        APPDATA: join(home, "AppData", "Roaming"),
        LOCALAPPDATA: join(home, "AppData", "Local"),
        TEMP: home,
        TMP: home,
      }
    : {}),
});

/**
 * Names npm isn't given when it fetches Copilot's runtime: the GitHub and Copilot sign-ins Gram
 * withholds from the runtime itself. npm needs none of them (its registry's own auth stays).
 */
export const withheldFromCopilotFetch = (name: string): boolean =>
  /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GH_CONFIG_DIR)$/.test(
    name,
  ) ||
  name.startsWith("COPILOT_") ||
  name.startsWith("GITHUB_COPILOT_");

/**
 * The only downloader Copilot's runtime is fetched with: the person's own `npm pack`, given none of
 * the sign-ins `withheldFromCopilotFetch` names.
 */
export const copilotNpmDownloader = (proc: ProcShape): Downloader =>
  npmPackDownloader(proc, withheldFromCopilotFetch);

/**
 * Starts `executable` as Gram's Copilot does, over stdio in an empty scratch home (and, on
 * Windows, a scratch profile) with nothing of the person's environment but `PATH`, asks its version (`status.get`), closes its input and waits
 * for it to exit, killing it if it doesn't within `SMOKE_EXIT_MS`. Fails unless it reports
 * `version`. Never signs in. It proves the native runtime loads, not that the package is whole:
 * the tree digest does that. A runtime that won't start, or exits before it reads the request
 * (its input closed under the write), fails it with that error. `start` spawns it.
 */
export const smokeCopilotRuntime = (
  executable: string,
  version: string,
  start: typeof spawn = spawn,
): Effect.Effect<void, { readonly message: string }> =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "gram-copilot-smoke-"))),
    (home) =>
      Effect.tryPromise({
        try: () =>
          new Promise<string>((resolve, reject) => {
            const child = start(
              executable,
              ["--headless", "--no-auto-update", "--no-auto-login", "--stdio"],
              {
                cwd: home,
                env: smokeEnv(home),
                stdio: ["pipe", "pipe", "ignore"],
                windowsHide: true,
              },
            );
            let reported: string | undefined;
            let failure: Error | undefined;
            const stop = (why: Error | undefined, after: number) =>
              setTimeout(() => {
                failure ??= why;
                child.kill("SIGKILL");
              }, after);
            let timer = stop(new Error(`it didn't answer within ${SMOKE_MS / 1000} s`), SMOKE_MS);
            let out = "";
            child.stdout.on("data", (bytes: Buffer) => {
              if (reported !== undefined) return;
              out = (out + bytes.toString("utf8")).slice(-SMOKE_OUTPUT_MAX);
              const match = /"version"\s*:\s*"([^"]+)"/.exec(out);
              if (match === null) return;
              reported = match[1]!;
              clearTimeout(timer);
              timer = stop(undefined, SMOKE_EXIT_MS);
              child.stdin.end();
            });
            const failedToStart = (error: Error) => {
              failure ??= error;
            };
            child.once("error", failedToStart);
            child.stdin.on("error", failedToStart);
            child.once("close", (code) => {
              clearTimeout(timer);
              if (reported !== undefined) resolve(reported);
              else
                reject(failure ?? new Error(`it exited (${code ?? "signal"}) before it answered`));
            });
            const request = JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "status.get",
              params: {},
            });
            child.stdin.write(`Content-Length: ${Buffer.byteLength(request)}\r\n\r\n${request}`);
          }),
        catch: (error) => ({ message: `Copilot's runtime didn't start: ${describe(error)}` }),
      }).pipe(
        Effect.flatMap((reported) =>
          reported === version
            ? Effect.void
            : Effect.fail({
                message: `Copilot's runtime reports ${reported}, not the ${version} Gram is pinned to.`,
              }),
        ),
      ),
    (home) =>
      Effect.tryPromise(() => rm(home, { recursive: true, force: true, maxRetries: 3 })).pipe(
        Effect.ignore,
      ),
  );

/**
 * An installed runtime's receipt: `RuntimeReceipt`'s, the tree it was unpacked into (a folder of
 * its own under `versions/<id>`, so a new install never replaces one in use), and a digest of every
 * file in that tree as it was extracted from the verified package, before anything ran.
 */
export interface CopilotReceipt extends RuntimeReceipt {
  readonly tree: string;
  readonly treeSha256: string;
}

const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TREE_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isCopilotReceipt = (receipt: RuntimeReceipt | undefined): receipt is CopilotReceipt => {
  if (receipt === undefined) return false;
  const { tree, treeSha256 } = receipt as Partial<CopilotReceipt>;
  return (
    typeof tree === "string" &&
    TREE_NAME.test(tree) &&
    typeof treeSha256 === "string" &&
    PLAIN_NAME.test(receipt.id) &&
    PLAIN_NAME.test(receipt.target) &&
    receipt.id === `${receipt.version}-${receipt.target}`
  );
};

const treeDir = (store: RuntimeStore, receipt: Pick<CopilotReceipt, "id" | "tree">) =>
  join(store.versionDir(receipt.id), receipt.tree);

export interface CopilotRuntimeDeps {
  /** `makeRuntimeStore(runtimeRoot(dataDir), "copilot")`. */
  readonly store: RuntimeStore;
  readonly downloader: Downloader;
  readonly smoke: (
    executable: string,
    version: string,
  ) => Effect.Effect<void, { readonly message: string }>;
  /** This machine's platform (`copilotPlatform`). */
  readonly platform: string | undefined;
  readonly now: () => number;
  /** In place of `storeFilesystemProblem`, for tests. */
  readonly filesystemProblem?: (dir: string) => string | undefined;
}

const packageJsonOf = async (root: string) => {
  const value: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  return Predicate.isObject(value) ? value : {};
};

/**
 * The selected runtime, when it is the pinned version for `platform` and every file of its tree
 * is still the one extracted from the verified package (`treeIntact`): its executable and receipt.
 */
export const installedCopilotReceipt = (
  store: RuntimeStore,
  platform: string | undefined = copilotPlatform(),
): Effect.Effect<{ readonly executable: string; readonly receipt: CopilotReceipt } | undefined> =>
  Effect.promise(async () => {
    const { current } = await store.readActive();
    if (!isCopilotReceipt(current)) return undefined;
    if (current.version !== COPILOT_RUNTIME_VERSION || current.target !== platform)
      return undefined;
    const executable = store.executable(current);
    if (!isStrictlyInside(treeDir(store, current), executable)) return undefined;
    return (await treeIntact(treeDir(store, current), current.treeSha256))
      ? { executable, receipt: current }
      : undefined;
  });

/** `installedCopilotReceipt`'s executable. */
export const installedCopilotRuntime = (
  store: RuntimeStore,
  platform?: string,
): Effect.Effect<string | undefined> =>
  installedCopilotReceipt(store, platform).pipe(Effect.map((found) => found?.executable));

/**
 * The selected runtime, for a session to start, with the store marked in use for as long as the
 * scope lasts (`holdStoreInUse`): no install in any Gram process prunes a tree meanwhile, so it is
 * checked whole only once held, and nothing can remove it between the check and the start.
 * `undefined`, holding nothing, when none is installed whole for `platform`; fails with why when
 * the store can't be held (another Gram pruning it for over 30 s, or a filesystem that can't lock).
 */
export const leaseInstalledCopilotRuntime = (
  store: RuntimeStore,
  platform: string | undefined = copilotPlatform(),
): Effect.Effect<string | undefined, StoreLockFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const lease = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        return scope;
      }),
    );
    const held = yield* holdStoreInUse(store.dir).pipe(Scope.provide(lease), Effect.result);
    if (held._tag === "Failure") {
      yield* Scope.close(lease, Exit.void);
      return yield* held.failure;
    }
    const found = yield* installedCopilotReceipt(store, platform);
    if (found === undefined) yield* Scope.close(lease, Exit.void);
    return found?.executable;
  });

/**
 * The pinned Copilot runtime, installed in Gram's store if it isn't already: fetched with the
 * person's own `npm pack` (their registry, auth and proxy), held back for `RELEASE_AGE_MS` after it
 * was published, checked against the pinned SHA-512 integrity, unpacked with limits into a tree of
 * its own, checked for the package and version it should be, digested whole, smoke-tested, and only
 * then selected (`active.json`, written beside and renamed into place). Resolves to its executable.
 *
 * One install runs at a time per store, across every Gram process (`withInstallLock`); each
 * re-reads the selection first, so a second caller reuses the first one's install. Cancelling stops
 * a wait for the lock or the download; every other step runs to its end, holding the lock, so no
 * half-published tree or late prune outlives a cancelled install. Trees other than the selected
 * one are removed only while no session in any Gram process runs from the store
 * (`whileStoreUnused`); until then they stay. What an install that died left in `staging/`, and a
 * selection it never renamed into place (`.active-*.json`), is cleared by the next, under the same
 * lock. Refused outright on a store whose filesystem can't be
 * trusted to lock (`storeFilesystemProblem`).
 */
export const ensureCopilotRuntime = (
  deps: CopilotRuntimeDeps,
  packages: ReadonlyArray<CopilotRuntimePackage> = COPILOT_RUNTIME_PACKAGES,
): Effect.Effect<string, RuntimeRefused | RuntimeInstallFailed> =>
  withInstallLock(
    deps.store.dir,
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const installed = yield* installedCopilotRuntime(deps.store, deps.platform);
        if (installed !== undefined) return installed;
        const wanted = packages.find((each) => each.platform === deps.platform);
        if (wanted === undefined)
          return yield* new RuntimeRefused({
            reason: "wrong-platform",
            message: "Gram has no Copilot runtime for this machine.",
          });
        const eligibleAt = Date.parse(wanted.publishedAt) + RELEASE_AGE_MS;
        if (!(deps.now() >= eligibleAt))
          return yield* new RuntimeRefused({
            reason: "too-new",
            message: `Copilot's runtime can be installed from ${new Date(eligibleAt).toISOString()}: releases wait at least 24 hours.`,
          });
        yield* Effect.promise(() => clearLeftovers(deps.store));
        return yield* Effect.acquireUseRelease(
          Effect.tryPromise({
            try: () => deps.store.makeStaging(),
            catch: (error) =>
              fail("download", `couldn't create the staging folder: ${describe(error)}`),
          }),
          (staging) => stageCopilot(deps, wanted, staging, restore),
          (staging) =>
            Effect.promise(() =>
              rm(staging, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined),
            ),
        );
      }),
    ),
    deps.filesystemProblem === undefined ? {} : { problem: deps.filesystemProblem },
  ).pipe(
    Effect.catchTag("StoreLockFailed", (error) =>
      Effect.fail(
        error.unlockable === true
          ? new RuntimeRefused({ reason: "unlockable-store", message: error.message })
          : fail("download", error.message),
      ),
    ),
  );

const clearLeftovers = async (store: RuntimeStore) => {
  await rm(store.stagingDir, { recursive: true, force: true, maxRetries: 3 }).catch(
    () => undefined,
  );
  for (const name of await readdir(store.dir).catch(() => [] as Array<string>)) {
    if (name.startsWith(".active-"))
      await rm(join(store.dir, name), { force: true }).catch(() => undefined);
  }
};

const removeTreesBut = async (store: RuntimeStore, keep: string) => {
  for (const id of await readdir(store.versionsDir).catch(() => [] as Array<string>)) {
    const versionDir = store.versionDir(id);
    if (!PLAIN_NAME.test(id) || !isStrictlyInside(store.versionsDir, versionDir)) continue;
    for (const name of await readdir(versionDir).catch(() => [] as Array<string>)) {
      const tree = join(versionDir, name);
      if (tree === keep || !isStrictlyInside(versionDir, tree)) continue;
      await rm(tree, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    }
    if ((await readdir(versionDir).catch(() => [""])).length === 0)
      await rm(versionDir, { recursive: true, force: true }).catch(() => undefined);
  }
};

const stageCopilot = (
  deps: CopilotRuntimeDeps,
  wanted: CopilotRuntimePackage,
  staging: string,
  cancellable: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const { store } = deps;
    const download = join(staging, "download");
    yield* Effect.promise(() => mkdir(download));
    const fetched = yield* cancellable(deps.downloader.fetch(wanted, download)).pipe(
      Effect.mapError((error) =>
        error.notYet === true
          ? new RuntimeRefused({ reason: "too-new", message: error.message })
          : fail("download", error.message),
      ),
    );
    if (!isStrictlyInside(download, fetched.path))
      return yield* fail("download", "the registry's tarball landed outside the staging folder");
    if (fetched.integrity !== wanted.npm.integrity)
      return yield* fail("verify", "the registry's integrity for the package isn't the pinned one");
    const digests = yield* Effect.tryPromise({
      try: (signal) => hashFile(fetched.path, signal),
      catch: (error) => fail("verify", describe(error)),
    });
    if (digests.integrity !== wanted.npm.integrity)
      return yield* fail("verify", "the download's SHA-512 doesn't match the pinned integrity");

    const unpacked = join(staging, "unpacked");
    yield* Effect.tryPromise({
      try: async (signal) => {
        await mkdir(unpacked);
        await extractTarGz(fetched.path, unpacked, UNPACK_LIMITS, signal);
      },
      catch: (error) =>
        fail(
          "unpack",
          error instanceof UnsafeArchive
            ? `the package holds something it shouldn't: ${error.message}`
            : describe(error),
        ),
    });
    const root = join(unpacked, "package");
    const manifest = yield* Effect.tryPromise({
      try: () => packageJsonOf(root),
      catch: (error) =>
        fail("unpack", `the package has no readable package.json: ${describe(error)}`),
    });
    if (manifest["name"] !== wanted.npm.package || manifest["version"] !== wanted.npm.version)
      return yield* fail(
        "unpack",
        `the package is ${String(manifest["name"])}@${String(manifest["version"])}, not ${wanted.npm.package}@${wanted.npm.version}`,
      );
    const entrypoint = copilotEntrypoint(wanted.platform);
    const isFile = yield* Effect.promise(() =>
      stat(join(root, entrypoint)).then(
        (info) => info.isFile(),
        () => false,
      ),
    );
    if (!isFile) return yield* fail("unpack", `the package has no ${entrypoint}`);

    const id = `${COPILOT_RUNTIME_VERSION}-${wanted.platform}`;
    const tree = randomUUID();
    const treeSha256 = yield* Effect.tryPromise({
      try: () => treeDigest(root),
      catch: (error) => fail("verify", `couldn't digest the package: ${describe(error)}`),
    });
    const entrypointSha256 = yield* Effect.tryPromise({
      try: async () => (await hashFile(join(root, entrypoint))).sha256,
      catch: (error) => fail("verify", describe(error)),
    });
    const placed = join(store.versionDir(id), tree);
    yield* Effect.tryPromise({
      try: async () => {
        await mkdir(store.versionDir(id), { recursive: true });
        await rename(root, placed);
      },
      catch: (error) => fail("unpack", `couldn't move the package into place: ${describe(error)}`),
    });
    const drop = Effect.promise(() =>
      rm(placed, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined),
    );
    const executable = join(placed, entrypoint);
    yield* deps.smoke(executable, COPILOT_RUNTIME_VERSION).pipe(
      Effect.mapError((error) => fail("test", error.message)),
      Effect.tapError(() => drop),
    );
    if (!(yield* Effect.promise(() => treeIntact(placed, treeSha256)))) {
      yield* drop;
      return yield* fail("test", "the runtime's files changed while it was tested");
    }
    const receipt: CopilotReceipt = {
      id,
      version: COPILOT_RUNTIME_VERSION,
      target: wanted.platform,
      archiveSha256: digests.sha256,
      archiveSize: (yield* Effect.promise(() => stat(fetched.path))).size,
      entrypoint: `${tree}/${entrypoint}`,
      entrypointSha256,
      source: "bundled",
      installedAt: new Date(deps.now()).toISOString(),
      tree,
      treeSha256,
    };
    yield* Effect.tryPromise({
      try: () => store.writeActive({ current: receipt }),
      catch: (error) => fail("activate", describe(error)),
    });
    yield* whileStoreUnused(
      store.dir,
      Effect.promise(() => removeTreesBut(store, placed)),
    );
    return executable;
  });
