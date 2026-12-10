import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
  copilotPlatform,
  ensureCopilotRuntime,
  installedCopilotRuntime,
  smokeCopilotRuntime,
  type CopilotRuntimeDeps,
} from "./copilot-runtime.ts";
import { makeRuntimeStore } from "./store.ts";
import { tarGz, type Entry } from "./tar.testing.ts";
import type { Downloader } from "./transaction.ts";

const PLATFORM = "darwin-arm64";
const NOW = Date.parse("2026-12-10T00:00:00Z");
const integrityOf = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A Copilot platform package as npm packs it: `package/`, its manifest and the runtime. */
const copilotPackage = (manifest: Record<string, unknown> = {}, extra: Array<Entry> = []) =>
  tarGz(
    [
      {
        name: "package.json",
        body: JSON.stringify({
          name: `@microsoft/copilot-sdk-${PLATFORM}`,
          version: "2.0.10",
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
  options: { integrity?: string; reported?: string; smoke?: string; now?: number } = {},
) => {
  dir = mkdtempSync(join(tmpdir(), "gram-copilot-runtime-"));
  const store = makeRuntimeStore(join(dir, "agents"), "copilot");
  const fetches: Array<string> = [];
  const smoked: Array<string> = [];
  const downloader: Downloader = {
    fetch: (artifact, into) =>
      Effect.promise(async () => {
        fetches.push(`${artifact.npm.package}@${artifact.npm.version}`);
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
    const path = join(
      store.versionDir(`${COPILOT_RUNTIME_VERSION}-${PLATFORM}`),
      copilotEntrypoint(PLATFORM),
    );
    expect(first).toEqual(Exit.succeed(path));
    expect(fetches).toEqual([`@microsoft/copilot-sdk-${PLATFORM}@2.0.10`]);
    expect(smoked).toEqual([path]);
    expect(
      existsSync(
        join(store.versionDir(`${COPILOT_RUNTIME_VERSION}-${PLATFORM}`), "ripgrep/bin/rg"),
      ),
    ).toBe(true);
    expect(await ensure(deps, pins)).toEqual(Exit.succeed(path));
    expect(fetches).toHaveLength(1);
  });

  it("fetches it again once its executable's bytes change", async () => {
    const { deps, fetches, pins } = world(copilotPackage());
    const path = await Effect.runPromise(ensureCopilotRuntime(deps, pins));
    writeFileSync(path, "tampered");
    chmodSync(path, 0o755);
    expect(await Effect.runPromise(installedCopilotRuntime(deps.store))).toBeUndefined();
    expect(await ensure(deps, pins)).toEqual(Exit.succeed(path));
    expect(fetches).toHaveLength(2);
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
      expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(
        /not @microsoft\/copilot-sdk-darwin-arm64@2\.0\.10/,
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
    expect(Exit.isFailure(exit) && String(exit.cause)).toMatch(/it exited \(1\.0\.123\)/);
    expect(await store.readActive()).toEqual({});
    expect(existsSync(store.versionDir(`${COPILOT_RUNTIME_VERSION}-${PLATFORM}`))).toBe(false);
  });

  it("holds a release back for 24 hours, and fetches nothing for an unknown platform", async () => {
    const early = world(copilotPackage(), { now: Date.parse("2026-12-09T00:00:00Z") });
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
});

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
    const dies = await Effect.runPromiseExit(smokeCopilotRuntime(script("exit 3"), "1.0.123"));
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
