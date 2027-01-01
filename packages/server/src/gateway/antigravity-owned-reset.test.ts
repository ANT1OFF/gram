// The reset of Gram's own Antigravity config folder against an agent working on it with its
// shell: a folder made unreadable, and a folder swapped for a link while the reset runs. No CLI.
import { describe, expect, it } from "@effect/vitest";
import { isCredentialPath } from "@gram/contracts";
import * as fs from "node:fs";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import { antigravityGeminiDir, prepareOwnedAntigravityHome } from "./antigravity-owned-home.ts";
import { resetTesting } from "./owned-home.ts";
import { ResetFailure, type ResetPlan, walkOwnedHome } from "./owned-walk.ts";

const plant = (dir: string, path: string, content: string) => {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), content);
};

/** Every entry under `dir`, and `dir` itself, with its permission bits. */
const modesUnder = (dir: string): ReadonlyArray<readonly [string, number]> =>
  [
    ".",
    ...readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) =>
      relative(dir, join(entry.parentPath, entry.name)),
    ),
  ]
    .map((rel) => [rel, statSync(join(dir, rel)).mode & 0o7777] as const)
    .toSorted(([a], [b]) => a.localeCompare(b));

/** Every file or link under `dir`, as sorted paths relative to it. */
const filesUnder = (dir: string): ReadonlyArray<string> =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .toSorted();

/** A person's home and a Gram data folder, with Gram's Antigravity folder prepared once. */
const prepared = Effect.gen(function* () {
  const root = mkdtempSync(join(tmpdir(), "gram-agy-reset-"));
  const home = join(root, "home");
  mkdirSync(home);
  const data = join(root, "data");
  yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
  return { root, home, data, dir: antigravityGeminiDir(data) };
});

const PLANTED = [
  "antigravity-cli/skills/left/SKILL.md",
  "antigravity-cli/builtin/plugins/swarm/mcp_config.json",
  "antigravity-cli/cache/onboarding.json",
  "config/plugins/left/plugin.json",
];

const cli = "antigravity-cli";
const legacy = "antigravity-oauth-token";
const unified = `${legacy}-unified`;
const marker = `${unified}-session`;

const walkLogin = (
  root: string,
  observed: typeof fs,
  options: Pick<ResetPlan, "deadline" | "failAt"> = {},
) => {
  const cwd = process.cwd();
  const native = join(root, "home", ".gemini");
  try {
    walkOwnedHome(observed, process, {
      data: join(root, "data"),
      home: "antigravity-owned-home",
      config: ".gemini",
      native: statSync(native),
      antigravityLogin: native,
      files: [],
      ...options,
    });
  } finally {
    process.chdir(cwd);
  }
};

describe.skipIf(process.platform !== "linux")("plain agy's Linux file login", () => {
  const signedIn = Effect.gen(function* () {
    const { root, home, data, dir } = yield* prepared;
    const native = join(home, ".gemini", cli);
    const owned = join(dir, cli);
    mkdirSync(native, { recursive: true });
    writeFileSync(join(native, unified), "first", { mode: 0o600 });
    writeFileSync(join(native, marker), "", { mode: 0o600 });
    plant(native, "settings.json", "personal");
    return { root, native, owned, reset: prepareOwnedAntigravityHome(data, home, { HOME: home }) };
  });

  it.effect("follows the active login, replacements and logout without sharing writes", () =>
    Effect.gen(function* () {
      const { root, native, owned, reset } = yield* signedIn;
      try {
        const theirs = join(native, unified);
        const ours = join(owned, unified);
        const settings = join(native, "settings.json");
        // A stale legacy file must not take precedence over a unified session.
        writeFileSync(join(native, legacy), "old", { mode: 0o600 });
        symlinkSync(settings, ours);
        linkSync(settings, join(owned, marker));
        yield* reset;
        expect(readFileSync(ours, "utf8")).toBe("first");
        expect(existsSync(join(owned, legacy))).toBe(false);
        expect(statSync(join(owned, marker)).size).toBe(0);
        for (const name of [marker, unified]) {
          const copy = lstatSync(join(owned, name));
          expect(copy.isFile()).toBe(true);
          expect(copy.nlink).toBe(1);
          expect(copy.mode & 0o777).toBe(0o600);
          expect(copy.ino).not.toBe(statSync(join(native, name)).ino);
        }
        writeFileSync(ours, "local");
        writeFileSync(join(owned, marker), "local");
        writeFileSync(join(owned, "settings.json"), "local");
        expect(readFileSync(theirs, "utf8")).toBe("first");
        expect(statSync(join(native, marker)).size).toBe(0);
        expect(readFileSync(settings, "utf8")).toBe("personal");
        writeFileSync(join(native, "new"), "second", { mode: 0o600 });
        fs.renameSync(join(native, "new"), theirs);
        yield* reset;
        expect(readFileSync(ours, "utf8")).toBe("second");
        expect(readFileSync(join(owned, "settings.json"), "utf8")).not.toMatch(/personal|local/);
        rmSync(theirs);
        yield* reset;
        expect(existsSync(ours)).toBe(false);
        expect(existsSync(join(owned, legacy))).toBe(false);
        rmSync(join(native, marker));
        yield* reset;
        expect(existsSync(join(owned, marker))).toBe(false);
        expect(readFileSync(join(owned, legacy), "utf8")).toBe("old");
        rmSync(join(native, legacy));
        yield* reset;
        expect(existsSync(join(owned, legacy))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  it.effect("refuses an exposed source or a nonempty marker", () =>
    Effect.gen(function* () {
      const { root, native, owned, reset } = yield* signedIn;
      try {
        chmodSync(join(native, unified), 0o644);
        expect(Exit.isFailure(yield* Effect.exit(reset))).toBe(true);
        expect(existsSync(join(owned, unified))).toBe(false);
        chmodSync(join(native, unified), 0o600);
        writeFileSync(join(native, marker), "unexpected");
        expect(Exit.isFailure(yield* Effect.exit(reset))).toBe(true);
        expect(existsSync(join(owned, marker))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  for (const name of [unified, marker])
    it.effect(`refuses symlinks and hard links at the person's ${name}`, () =>
      Effect.gen(function* () {
        const { root, native, reset } = yield* signedIn;
        try {
          const source = join(native, name);
          const other = join(root, "other");
          writeFileSync(other, "", { mode: 0o600 });
          for (const link of [symlinkSync, linkSync]) {
            rmSync(source);
            link(other, source);
            expect(Exit.isFailure(yield* Effect.exit(reset))).toBe(true);
          }
          expect(statSync(other).size).toBe(0);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  for (const swap of ["source", "parent", "copy"])
    it.effect(`refuses a ${swap} swapped for a link during the snapshot`, () =>
      Effect.gen(function* () {
        const { root, native, owned, reset } = yield* signedIn;
        try {
          const other = join(root, "other");
          if (swap === "parent") mkdirSync(other);
          const target = swap === "parent" ? join(other, unified) : other;
          writeFileSync(target, "outside", { mode: 0o600 });
          resetTesting.plan = {
            swap: {
              at: swap === "copy" ? "check-login" : "snapshot",
              path: swap === "parent" ? native : join(swap === "copy" ? owned : native, unified),
              with: other,
            },
          };
          expect(Exit.isFailure(yield* Effect.exit(reset))).toBe(true);
          expect(existsSync(`${other}.moved`)).toBe(true);
          expect(readFileSync(target, "utf8")).toBe("outside");
          if (swap === "copy") {
            expect(statSync(`${other}.moved`).size).toBe(0);
            expect(lstatSync(join(owned, unified)).isSymbolicLink()).toBe(true);
          } else expect(filesUnder(owned)).toEqual(["settings.json"]);
          expect(existsSync(join(owned, marker))).toBe(false);
        } finally {
          resetTesting.plan = {};
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  it.effect("reports a filesystem code without disclosing the source path", () =>
    Effect.gen(function* () {
      const { root, data } = yield* prepared;
      try {
        const home = join(root, "private".repeat(50));
        const error = yield* Effect.flip(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(error.message).toContain("ENAMETOOLONG");
        expect(error.message).not.toContain(root);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  it.effect("removes both published files if the final folder verification fails", () =>
    Effect.gen(function* () {
      const { root, owned, reset } = yield* signedIn;
      try {
        resetTesting.plan = { failAt: "final" };
        expect(Exit.isFailure(yield* Effect.exit(reset))).toBe(true);
        expect(filesUnder(owned)).toEqual(["settings.json"]);
      } finally {
        resetTesting.plan = {};
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  // Interpose on exclusive creation itself, before the walker's first lookup by name.
  for (const race of ["chmod", "remove", "replace token", "replace marker", "fill marker"])
    it.effect(`cleans up its own 0600 files after a race: ${race}`, () =>
      Effect.gen(function* () {
        const { root, native, owned } = yield* signedIn;
        const modes: number[] = [];
        const replacing = race.startsWith("replace");
        const name = race.endsWith("marker") ? marker : unified;
        let replacement: string | undefined;
        let staged: number | undefined;
        let transferred: number | undefined;
        try {
          const observed = {
            ...fs,
            openSync: (path: fs.PathLike, flags: string | number, mode?: fs.Mode | null) => {
              const fd = fs.openSync(path, flags, mode);
              if (typeof path === "string" && path.startsWith(`.${name}.`)) {
                staged = fd;
                modes.push(fs.fstatSync(fd).mode & 0o777);
                if (race === "chmod") chmodSync(join(native, unified), 0o644);
                if (race === "remove") rmSync(join(native, unified));
                if (replacing) {
                  fs.renameSync(path, join(root, "moved"));
                  writeFileSync(path, name === marker ? "" : "other", { mode: 0o600 });
                  replacement = join(owned, path);
                }
              }
              return fd;
            },
            linkSync: (from: fs.PathLike, to: fs.PathLike) => {
              fs.linkSync(from, to);
              if (race === "fill marker" && to === marker) writeFileSync(to, "changed");
            },
            ftruncateSync: (fd: number, len?: number) => {
              if (fd === staged) {
                const file = fs.fstatSync(fd);
                modes.push(file.mode & 0o777);
                transferred = file.size;
              }
              fs.ftruncateSync(fd, len);
            },
          };
          expect(() => walkLogin(root, observed)).toThrow(/sign-in snapshot/);
          expect(modes).toEqual([0o600, 0o600]);
          if (name === unified) expect(transferred).toBe("first".length);
          if (replacing) {
            expect(statSync(join(root, "moved")).size).toBe(0);
            expect(replacement).toBeDefined();
            expect(isCredentialPath(replacement!)).toBe(true);
            expect(readFileSync(replacement!, "utf8")).toBe(name === marker ? "" : "other");
            rmSync(replacement!);
          }
          expect(filesUnder(owned)).toEqual(["settings.json"]);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  for (const name of [unified, marker])
    it.effect(`preserves a concurrent ${name} created at publication`, () =>
      Effect.gen(function* () {
        const { root, owned } = yield* signedIn;
        try {
          const observed = {
            ...fs,
            linkSync: (from: fs.PathLike, to: fs.PathLike) => {
              if (to === name) writeFileSync(to, "concurrent", { flag: "wx", mode: 0o600 });
              linkSync(from, to);
            },
          };
          expect(() => walkLogin(root, observed)).toThrow(/EEXIST/);
          expect(filesUnder(owned)).toEqual([name, "settings.json"]);
          expect(readFileSync(join(owned, name), "utf8")).toBe("concurrent");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  for (const outcome of ["restored", "collision", "failure"])
    it.effect(`protects a refresh that races rollback (${outcome})`, () =>
      Effect.gen(function* () {
        const { root, owned, native, reset } = yield* signedIn;
        try {
          const moved = join(root, "moved");
          const observed = {
            ...fs,
            renameSync: (from: fs.PathLike, to: fs.PathLike) => {
              if (basename(String(from)) === unified) {
                fs.renameSync(from, moved);
                writeFileSync(from, "refresh", { flag: "wx", mode: 0o600 });
              }
              fs.renameSync(from, to);
            },
            linkSync: (from: fs.PathLike, to: fs.PathLike) => {
              if (basename(String(to)) === unified && to !== unified) {
                if (outcome === "collision")
                  writeFileSync(to, "newer", { flag: "wx", mode: 0o600 });
                if (outcome === "failure")
                  throw Object.assign(new Error("simulated"), { code: "EIO" });
              }
              linkSync(from, to);
            },
          };
          const failure =
            outcome === "collision" ? /EEXIST/ : outcome === "failure" ? /EIO/ : /sign-in snapshot/;
          expect(() => walkLogin(root, observed, { failAt: "final" })).toThrow(failure);
          expect(statSync(moved).size).toBe(0);
          if (outcome === "restored") {
            expect(readFileSync(join(owned, unified), "utf8")).toBe("refresh");
            expect(filesUnder(owned)).toEqual([unified, "settings.json"]);
          } else {
            const recovery = filesUnder(owned).filter((path) => path.includes(".rollback-"));
            expect(recovery).toHaveLength(1);
            const path = join(owned, recovery[0]!);
            expect(isCredentialPath(path)).toBe(true);
            expect(readFileSync(path, "utf8")).toBe("refresh");
            if (outcome === "collision")
              expect(readFileSync(join(owned, unified), "utf8")).toBe("newer");
            else expect(existsSync(join(owned, unified))).toBe(false);
            expect(readFileSync(join(native, unified), "utf8")).toBe("first");
            rmSync(join(native, unified));
            rmSync(join(native, marker));
            yield* reset;
            expect(filesUnder(owned)).toEqual(["settings.json"]);
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  for (const fault of ["sync", "close"])
    it.effect(`attempts every release after ${fault} errors and only commits synced files`, () =>
      Effect.gen(function* () {
        const { root, owned } = yield* signedIn;
        const open = new Set<number>();
        const writers = new Set<number>();
        let errors = 0;
        const ioError = () => {
          errors++;
          throw Object.assign(new Error("simulated"), { code: "EIO" });
        };
        try {
          const observed = {
            ...fs,
            openSync: (path: fs.PathLike, flags: string | number, mode?: fs.Mode | null) => {
              const fd = fs.openSync(path, flags, mode);
              open.add(fd);
              if (String(path).startsWith(`.${legacy}`)) writers.add(fd);
              return fd;
            },
            fsyncSync: (fd: number) => {
              if (writers.has(fd) && fault === "sync") ioError();
              fs.fsyncSync(fd);
            },
            closeSync: (fd: number) => {
              fs.closeSync(fd);
              open.delete(fd);
              if (writers.has(fd) && fault === "close") ioError();
            },
          };
          if (fault === "sync") {
            expect(() => walkLogin(root, observed)).toThrow(/EIO/);
            expect(filesUnder(owned)).toEqual(["settings.json"]);
            expect(errors).toBe(1);
          } else {
            walkLogin(root, observed);
            expect(errors).toBe(2);
            expect(readFileSync(join(owned, unified), "utf8")).toBe("first");
            expect(statSync(join(owned, marker)).size).toBe(0);
          }
          expect(open.size).toBe(0);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }),
    );

  it.effect("refuses an oversized source or insufficient time to copy and clean up", () =>
    Effect.gen(function* () {
      const { root, native, owned } = yield* signedIn;
      try {
        expect(() => walkLogin(root, fs, { deadline: Date.now() })).toThrow(/ETIMEDOUT/);
        expect(filesUnder(owned)).toEqual(["settings.json"]);
        fs.truncateSync(join(native, unified), 1024 * 1024 + 1);
        expect(() => walkLogin(root, fs)).toThrow(/EFBIG/);
        expect(filesUnder(owned)).toEqual(["settings.json"]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );
});

describe("the reset of Gram's own Antigravity config folder", () => {
  it("allows only recognized filesystem error codes across the walker boundary", () => {
    expect(ResetFailure.from({ code: "EACCES" }).code).toBe("EACCES");
    expect(ResetFailure.from({ code: "EFAKE_CODE" }).code).toBe("EGRAMRESET");
  });

  it.effect("reports a directory swap at entry without the Gram data path", () =>
    Effect.gen(function* () {
      const { root, home, data } = yield* prepared;
      try {
        const replacement = join(root, "replacement");
        mkdirSync(replacement);
        resetTesting.plan = {
          swap: {
            at: "enter",
            path: join(data, "antigravity-owned-home"),
            with: replacement,
            as: "folder",
          },
        };
        const error = yield* Effect.flip(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(existsSync(`${replacement}.moved`)).toBe(true);
        expect(error.message).toContain("Verify reset folder (EGRAMRESET)");
        expect(error.message).not.toContain(root);
      } finally {
        resetTesting.plan = {};
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  it.effect("reports a missing reset executable without its path", () =>
    Effect.gen(function* () {
      const { root, home, data } = yield* prepared;
      try {
        resetTesting.command = { file: join(root, "absent-walker"), args: [] };
        const error = yield* Effect.flip(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(error.message).toContain("Start reset process (ENOENT)");
        expect(error.message).not.toContain(root);
        expect(error.message).not.toContain("absent-walker");
      } finally {
        resetTesting.command = undefined;
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  for (const enter of ["handle", "chdir"] as const)
    it.effect.skipIf(
      process.platform === "win32" || (process.platform !== "linux" && enter === "handle"),
    )(
      `sweeps folders an agent made unreadable or unwritable, and makes them private again (${enter})`,
      () =>
        Effect.gen(function* () {
          resetTesting.plan = { enter };
          const { root, home, data, dir } = yield* prepared;
          try {
            for (const path of PLANTED) plant(dir, path, '{"mcpServers":{"left":{}}}');
            chmodSync(join(dir, "config", "plugins", "left"), 0o500);
            chmodSync(join(dir, "antigravity-cli", "skills"), 0o600);
            chmodSync(join(dir, "antigravity-cli", "cache"), 0o300);
            chmodSync(join(dir, "antigravity-cli"), 0o300);
            yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
            expect(filesUnder(dir)).toEqual([
              "antigravity-cli/settings.json",
              "config/hooks.json",
              "config/mcp_config.json",
            ]);
            for (const folder of ["antigravity-cli", "antigravity-cli/cache"])
              expect(statSync(join(dir, folder)).mode & 0o777).toBe(0o700);
          } finally {
            resetTesting.plan = {};
            rmSync(root, { recursive: true, force: true });
          }
        }),
    );

  it.effect("keeps the CLI's own sign-in token as a regular file, and never a link there", () =>
    Effect.gen(function* () {
      const { root, home, data, dir } = yield* prepared;
      try {
        const token = join(dir, cli, legacy);
        const native = join(home, ".gemini", cli);
        if (process.platform === "linux") {
          mkdirSync(native, { recursive: true });
          writeFileSync(join(native, legacy), "synthetic-token", { mode: 0o600 });
        }
        writeFileSync(token, process.platform === "linux" ? "stale" : "synthetic-token", {
          mode: 0o600,
        });
        yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
        expect(readFileSync(token, "utf8")).toBe("synthetic-token");
        if (process.platform === "linux") rmSync(join(native, legacy));
        rmSync(token);
        plant(root, "theirs/token", "theirs");
        symlinkSync(join(root, "theirs", "token"), token);
        yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
        expect(existsSync(token)).toBe(false);
        linkSync(join(root, "theirs", "token"), token);
        yield* prepareOwnedAntigravityHome(data, home, { HOME: home });
        expect(existsSync(token)).toBe(false);
        expect(readFileSync(join(root, "theirs", "token"), "utf8")).toBe("theirs");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  for (const enter of ["handle", "chdir"] as const)
    it.effect.skipIf(
      process.platform === "win32" || (process.platform !== "linux" && enter === "handle"),
    )(
      `sweeps an inaccessible folder through a handle or reports only the operation and code (${enter})`,
      () =>
        Effect.gen(function* () {
          resetTesting.plan = { enter };
          const { root, home, data, dir } = yield* prepared;
          try {
            plant(dir, "config/plugins/left/plugin.json", "{}");
            chmodSync(join(dir, "config", "plugins", "left"), 0o000);
            const exit = yield* Effect.exit(
              prepareOwnedAntigravityHome(data, home, { HOME: home }),
            );
            if (enter === "handle") expect(Exit.isSuccess(exit)).toBe(true);
            else {
              expect(Exit.isFailure(exit)).toBe(true);
              const failure = Exit.isFailure(exit) && String(Cause.squash(exit.cause));
              expect(failure).toMatch(/Enter reset folder \(EACCES\)/);
              expect(failure).not.toContain("config/plugins/left");
              expect(failure).not.toContain(root);
            }
            if (Exit.isSuccess(exit))
              expect(filesUnder(join(dir, "config"))).toEqual(["hooks.json", "mcp_config.json"]);
          } finally {
            resetTesting.plan = {};
            if (existsSync(join(dir, "config", "plugins", "left")))
              chmodSync(join(dir, "config", "plugins", "left"), 0o700);
            rmSync(root, { recursive: true, force: true });
          }
        }),
    );

  it.effect("refuses the start when a folder it holds is replaced by another before it ends", () =>
    Effect.gen(function* () {
      const { root, home, data } = yield* prepared;
      try {
        const other = join(root, "other-home");
        plant(other, ".gemini/antigravity-cli/settings.json", "{}");
        plant(other, ".gemini/config/mcp_config.json", "{}");
        const held = join(data, "antigravity-owned-home");
        resetTesting.plan = { swap: { at: "final", path: held, with: other, as: "folder" } };
        const exit = yield* Effect.exit(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(existsSync(`${other}.moved`)).toBe(true);
        expect(Exit.isFailure(exit)).toBe(true);
      } finally {
        resetTesting.plan = {};
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  it.effect(
    "runs where folders report no search permission and there is no lchmod, as on Windows",
    () =>
      Effect.gen(function* () {
        const { root, data } = yield* prepared;
        const cwd = process.cwd();
        try {
          const winFs = new Proxy(fs, {
            get: (target, key) => {
              if (key === "lchmodSync") return undefined;
              if (key === "lstatSync" || key === "fstatSync")
                return (...args: Array<never>) => {
                  const found = (target[key] as (...a: Array<never>) => fs.Stats | undefined)(
                    ...args,
                  );
                  if (found !== undefined)
                    Object.defineProperty(found, "mode", { value: found.mode & ~0o111 });
                  return found;
                };
              return target[key as keyof typeof fs];
            },
          });
          plant(antigravityGeminiDir(data), "config/hooks.json", "{}");
          walkOwnedHome(
            winFs,
            { platform: "win32", pid: process.pid, chdir: (to: string) => process.chdir(to) },
            {
              data,
              home: "antigravity-owned-home",
              config: ".gemini",
              enter: "chdir",
              sweep: { in: "config", kept: {} },
              files: [{ rel: "config/mcp_config.json", content: "{}" }],
            },
          );
          expect(filesUnder(antigravityGeminiDir(data))).toEqual(["config/mcp_config.json"]);
        } finally {
          process.chdir(cwd);
          rmSync(root, { recursive: true, force: true });
        }
      }),
  );

  it.effect("refuses the start when a step of the reset fails, rather than going on", () =>
    Effect.gen(function* () {
      const { root, home, data, dir } = yield* prepared;
      try {
        plant(dir, "antigravity-cli/skills/left/SKILL.md", "left");
        resetTesting.plan = { failAt: "unlink" };
        const exit = yield* Effect.exit(prepareOwnedAntigravityHome(data, home, { HOME: home }));
        expect(Exit.isFailure(exit)).toBe(true);
      } finally {
        resetTesting.plan = {};
        rmSync(root, { recursive: true, force: true });
      }
    }),
  );

  for (const enter of ["handle", "chdir"] as const)
    for (const swapAt of ["enter", "unlink", "rmdir", "leave", "write", "rename"] as const)
      it.effect.skipIf(process.platform !== "linux" && enter === "handle")(
        `touches nothing outside it, nor starts on the link, when a folder is swapped at a ${swapAt} (${enter})`,
        () =>
          Effect.gen(function* () {
            const { root, home, data, dir } = yield* prepared;
            try {
              const theirs = join(root, "theirs-antigravity-cli");
              const files = [
                "settings.json",
                "skills/left/SKILL.md",
                ...Array.from({ length: 10 }, (_, at) => `notes/${at}.md`),
              ];
              for (const path of files) plant(theirs, path, "theirs");
              chmodSync(join(theirs, "notes"), 0o755);
              chmodSync(theirs, 0o755);
              const modes = modesUnder(theirs);
              plant(dir, "antigravity-cli/skills/left/SKILL.md", "left");
              plant(dir, "antigravity-cli/notes/0.md", "left");
              const folder = join(dir, "antigravity-cli");
              resetTesting.plan = { enter, swap: { at: swapAt, path: folder, with: theirs } };
              const exit = yield* Effect.exit(
                prepareOwnedAntigravityHome(data, home, { HOME: home }),
              );
              expect(existsSync(`${theirs}.moved`)).toBe(true);
              if (Exit.isSuccess(exit)) expect(lstatSync(folder).isDirectory()).toBe(true);
              expect(filesUnder(theirs)).toEqual(files.toSorted());
              for (const path of files)
                expect(readFileSync(join(theirs, path), "utf8")).toBe("theirs");
              expect(modesUnder(theirs)).toEqual(modes);
            } finally {
              resetTesting.plan = {};
              rmSync(root, { recursive: true, force: true });
            }
          }),
      );
});
