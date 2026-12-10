import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStrictlyInside } from "@gram/git";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import { RELEASE_AGE_MS } from "./gate.ts";
import { hashFile, sha256File, type RuntimeReceipt, type RuntimeStore } from "./store.ts";
import { extractTarGz, UnsafeArchive } from "./tar.ts";
import { RuntimeInstallFailed, RuntimeRefused, type Downloader } from "./transaction.ts";

/** The Copilot SDK version whose runtime Gram fetches: `@gram/agents`' exact pin. */
export const COPILOT_RUNTIME_SDK_VERSION = "2.0.10";

/** The runtime that SDK ships, as it reports its own version. */
export const COPILOT_RUNTIME_VERSION = "1.0.123";

/** One platform's runtime package, by npm coordinates and the registry's integrity for it. */
export interface CopilotRuntimePackage {
  readonly platform: string;
  readonly npm: { readonly package: string; readonly version: string; readonly integrity: string };
  /** When the registry published it, ISO 8601: nothing installs it within `RELEASE_AGE_MS`. */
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
    "sha512-uSfZZ8ov5mIwwUFDGiYBAuLYe/XW44LBL4c/ohzTn5hvUIh6CiVCiTLNXKfkq6ZIapVgJ7ewG0rhtbcgRjBeOg==",
    "2026-12-08T18:11:38.390Z",
  ),
  pinned(
    "darwin-x64",
    "sha512-tTxJ37uz0cpX7AEatZV0iwyfd5gXHYqBiy4VzZcqNBA9ZQMop3GfPXiLGLdu644QGSQ+uBA4GxWB2W3c0YwuAg==",
    "2026-12-08T18:13:03.323Z",
  ),
  pinned(
    "linux-arm64",
    "sha512-WSRz3gqMtC0RT52CmI7S2Ka7Bb/fWmZ8F+GUtzVvbDpjWXIKRTZ9NoRoTDzQBZxcZQC+ZcELrC3SIIwcyX7bWg==",
    "2026-12-08T18:13:23.504Z",
  ),
  pinned(
    "linux-x64",
    "sha512-B0xvKmPrEpUnS3ezxq2HHDsQiWxUHY84SZ6FPze0rkoMttZyerxLZDseN6P1xp4SML+TlO6hg1Kt6OB2uUmG9g==",
    "2026-12-08T18:12:45.049Z",
  ),
  pinned(
    "win32-arm64",
    "sha512-w2YLl3V9WT8NEa1AR+tYwe3h59sI+pe27yqAOhr2dgtgVJm2zYPHlXo74YAeM8GFP02S1gGTQbVUHsV5kJmaCQ==",
    "2026-12-08T18:12:38.241Z",
  ),
  pinned(
    "win32-x64",
    "sha512-9ebTby8pHqYiUcXxJ8QGwLA5nU7NMLGxHeSu2jhj29Ptid/euBeFo1pmPLt/SUwZD1rPJq9TFN0VqWNfFtNxcA==",
    "2026-12-08T18:13:54.003Z",
  ),
];

/**
 * This machine's Copilot platform, or `undefined` where Gram fetches none. musl Linux has packages
 * of its own, which this doesn't tell apart yet, so Linux is glibc's.
 */
export const copilotPlatform = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined => {
  const name = `${platform}-${arch}`;
  return COPILOT_RUNTIME_PACKAGES.some((each) => each.platform === name) ? name : undefined;
};

/** The executable inside an unpacked package, relative to its root. */
export const copilotEntrypoint = (platform: string): string =>
  `prebuilds/${platform}/${platform.startsWith("win32-") ? "copilot-runtime.exe" : "copilot-runtime"}`;

const UNPACK_LIMITS = { maxEntries: 5_000, maxBytes: 1024 * 1024 * 1024 };
const SMOKE_MS = 30_000;

const fail = (step: RuntimeInstallFailed["step"], message: string) =>
  new RuntimeInstallFailed({ step, message });

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Starts `executable` as Gram's Copilot does, over stdio in an empty scratch home with nothing of
 * the person's environment but `PATH`, asks its version (`status.get`) and closes its input,
 * which it answers by exiting. Fails unless it reports `version`. Never signs in.
 */
export const smokeCopilotRuntime = (
  executable: string,
  version: string,
): Effect.Effect<void, { readonly message: string }> =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "gram-copilot-smoke-"))),
    (home) =>
      Effect.tryPromise({
        try: () =>
          new Promise<string>((resolve, reject) => {
            const child = spawn(
              executable,
              ["--headless", "--no-auto-update", "--no-auto-login", "--stdio"],
              {
                cwd: home,
                env: {
                  PATH: process.env["PATH"] ?? "",
                  HOME: home,
                  COPILOT_HOME: join(home, "copilot"),
                  GH_CONFIG_DIR: join(home, "gh"),
                  COPILOT_DISABLE_KEYTAR: "1",
                },
                stdio: ["pipe", "pipe", "ignore"],
                windowsHide: true,
              },
            );
            const timer = setTimeout(() => {
              child.kill("SIGKILL");
              reject(new Error(`it didn't answer within ${SMOKE_MS / 1000} s`));
            }, SMOKE_MS);
            let out = "";
            child.stdout.on("data", (bytes: Buffer) => {
              out += bytes.toString("utf8");
              const match = /"version"\s*:\s*"([^"]+)"/.exec(out);
              if (match === null) return;
              clearTimeout(timer);
              child.stdin.end();
              resolve(match[1]!);
            });
            child.once("error", (error) => {
              clearTimeout(timer);
              reject(error);
            });
            child.once("exit", (code) => {
              clearTimeout(timer);
              reject(new Error(`it exited (${code ?? "signal"}) before it answered`));
            });
            const body = JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "status.get",
              params: {},
            });
            child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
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
    (home) => Effect.promise(() => rm(home, { recursive: true, force: true, maxRetries: 3 })),
  );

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
}

const packageJsonOf = async (root: string) => {
  const value: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  return Predicate.isObject(value) ? value : {};
};

/** The selected runtime's executable, when it is there with the bytes it was installed with. */
export const installedCopilotRuntime = (store: RuntimeStore): Effect.Effect<string | undefined> =>
  Effect.promise(async () => {
    const { current } = await store.readActive();
    if (current?.version !== COPILOT_RUNTIME_VERSION) return undefined;
    return (await store.intact(current)) ? store.executable(current) : undefined;
  });

/**
 * The pinned Copilot runtime, installed in Gram's store if it isn't already: fetched with the
 * person's own `npm pack` (their registry, auth and proxy), held back for `RELEASE_AGE_MS` after it
 * was published, checked against the pinned SHA-512 integrity, unpacked with limits, checked for the
 * package and version it should be, and smoke-tested before it is selected. Resolves to its
 * executable. An executable whose bytes changed since it was installed is fetched again.
 */
export const ensureCopilotRuntime = (
  deps: CopilotRuntimeDeps,
  packages: ReadonlyArray<CopilotRuntimePackage> = COPILOT_RUNTIME_PACKAGES,
): Effect.Effect<string, RuntimeRefused | RuntimeInstallFailed> =>
  Effect.gen(function* () {
    const installed = yield* installedCopilotRuntime(deps.store);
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
    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () => deps.store.makeStaging(),
        catch: (error) =>
          fail("download", `couldn't create the staging folder: ${describe(error)}`),
      }),
      (staging) => stageCopilot(deps, wanted, staging),
      (staging) =>
        Effect.promise(() => rm(staging, { recursive: true, force: true, maxRetries: 5 })),
    );
  });

const stageCopilot = (deps: CopilotRuntimeDeps, wanted: CopilotRuntimePackage, staging: string) =>
  Effect.gen(function* () {
    const { store } = deps;
    const download = join(staging, "download");
    yield* Effect.promise(() => mkdir(download));
    const fetched = yield* deps.downloader
      .fetch(wanted, download)
      .pipe(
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
    yield* Effect.tryPromise({
      try: () => store.commit(root, id),
      catch: (error) => fail("unpack", `couldn't move the package into place: ${describe(error)}`),
    });
    const executable = join(store.versionDir(id), entrypoint);
    yield* deps.smoke(executable, COPILOT_RUNTIME_VERSION).pipe(
      Effect.mapError((error) => fail("test", error.message)),
      Effect.tapError(() =>
        Effect.promise(() =>
          rm(store.versionDir(id), { recursive: true, force: true, maxRetries: 5 }),
        ),
      ),
    );
    const receipt: RuntimeReceipt = {
      id,
      version: COPILOT_RUNTIME_VERSION,
      target: wanted.platform,
      archiveSha256: digests.sha256,
      archiveSize: (yield* Effect.promise(() => stat(fetched.path))).size,
      entrypoint,
      entrypointSha256: yield* Effect.tryPromise({
        try: () => sha256File(executable),
        catch: (error) => fail("verify", describe(error)),
      }),
      source: "bundled",
      installedAt: new Date(deps.now()).toISOString(),
    };
    yield* Effect.tryPromise({
      try: () => store.writeActive({ current: receipt }),
      catch: (error) => fail("activate", describe(error)),
    });
    yield* Effect.promise(() => store.prune(new Set([id])));
    return executable;
  });
