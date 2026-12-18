// The Antigravity CLI's login is read where `agy` itself would load it, decoded as `go-keyring`
// writes it, and read down to what an import sends. Every store here is synthetic, every keyring is
// a fake runner, and every file is in a temporary folder: no real keychain, credential store or
// `~/.gemini` is read.

import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AGY_STORE_MOST_BYTES,
  type AgyPlaces,
  type AgySource,
  agyLoginFile,
  decodeKeyringValue,
  linuxKeyring,
  macKeyring,
  parseAgyStore,
  readAgyLogin,
  readOwnFile,
  type RunTool,
  type ToolRun,
  WINDOWS_CREDENTIAL_SCRIPT,
  windowsKeyring,
} from "./agent-login-read.ts";

const REFRESH = `synthetic-refresh-${"r".repeat(24)}`;

const store = (over: { refresh?: string; expiry?: string; method?: string; email?: string } = {}) =>
  JSON.stringify({
    token: {
      access_token: "synthetic-access",
      token_type: "Bearer",
      refresh_token: over.refresh ?? REFRESH,
      expiry: over.expiry ?? "2026-12-14T10:00:00Z",
      expires_in: 3599,
    },
    auth_method: over.method ?? "consumer",
    id_token_email: over.email ?? "someone@example.com",
    writer_id: "synthetic-writer",
  });

const value = (text: string): AgySource => ({ value: Buffer.from(text) });
const NONE: AgySource = { none: true };

describe("a keyring value as go-keyring writes it", () => {
  it("decodes base64 and hex under their prefixes, and takes anything else as it is", () => {
    const json = store();
    expect(
      decodeKeyringValue(
        Buffer.from(`go-keyring-base64:${Buffer.from(json).toString("base64")}\n`),
      )?.toString(),
    ).toBe(json);
    expect(
      decodeKeyringValue(
        Buffer.from(`go-keyring-encoded:${Buffer.from(json).toString("hex")}`),
      )?.toString(),
    ).toBe(json);
    expect(decodeKeyringValue(Buffer.from(json))?.toString()).toBe(json);
  });

  it("refuses a prefix whose text isn't what it says", () => {
    expect(decodeKeyringValue(Buffer.from("go-keyring-base64:not base64!"))).toBeUndefined();
    expect(decodeKeyringValue(Buffer.from("go-keyring-base64:abc"))).toBeUndefined();
    expect(decodeKeyringValue(Buffer.from("go-keyring-encoded:abz"))).toBeUndefined();
  });
});

describe("agy's store, read down to an import", () => {
  it("keeps the refresh token, its type, the method, the account and when it ends", () => {
    expect(parseAgyStore(Buffer.from(store()))).toEqual({
      refreshToken: REFRESH,
      tokenType: "Bearer",
      authMethod: "consumer",
      email: "someone@example.com",
      expiry: Date.parse("2026-12-14T10:00:00Z"),
    });
  });

  it("takes the smallest store agy accepts, with no account or expiry", () => {
    const smallest = JSON.stringify({
      token: { token_type: "bearer", refresh_token: REFRESH },
      auth_method: "consumer",
    });
    expect(parseAgyStore(Buffer.from(smallest))).toEqual({
      refreshToken: REFRESH,
      tokenType: "Bearer",
      authMethod: "consumer",
      expiry: Number.NEGATIVE_INFINITY,
    });
  });

  it("refuses a store with no refresh token of Google's shape, another token type, or no method", () => {
    for (const bad of [
      "",
      "not json",
      "[]",
      JSON.stringify({ token: { token_type: "Bearer" }, auth_method: "consumer" }),
      store({ refresh: "short" }),
      store({ refresh: `has space ${"x".repeat(30)}` }),
      JSON.stringify({ token: { token_type: "MAC", refresh_token: REFRESH }, auth_method: "c" }),
      JSON.stringify({ token: { token_type: "Bearer", refresh_token: REFRESH } }),
      JSON.stringify({ token: { token_type: "Bearer", refresh_token: REFRESH }, auth_method: 1 }),
    ])
      expect(parseAgyStore(Buffer.from(bad)), bad).toBeUndefined();
    expect(parseAgyStore(Buffer.alloc(AGY_STORE_MOST_BYTES + 1, 0x20))).toBeUndefined();
  });

  it("keeps an account only when it is an address a hosted site takes as one", () => {
    for (const email of [
      "someone@example.com",
      "first.last+tag@sub.example.co.uk",
      "someone@ex-am-ple.com",
      "someone@a.io",
    ])
      expect(parseAgyStore(Buffer.from(store({ email })))?.email, email).toBe(email);
    for (const email of [
      "not an address",
      "someone@localhost",
      ".someone@example.com",
      "some..one@example.com",
      "someone.@example.com",
      "someone@-example.com",
      "someone@example-.com",
      "someone@sub-.example.com",
      "someone@example.c",
      `${"a".repeat(250)}@example.com`,
    ])
      expect(parseAgyStore(Buffer.from(store({ email })))?.email, email).toBeUndefined();
  });
});

const places = (over: Partial<AgyPlaces> & { files?: Record<string, AgySource> }): AgyPlaces => ({
  keyring: over.keyring ?? (async () => NONE),
  file: over.file ?? (async (path) => over.files?.[path] ?? NONE),
  exists: over.exists ?? (async () => false),
  geminiDirs: over.geminiDirs ?? ["/home/someone/.gemini", "/data/antigravity-owned-home/.gemini"],
});

describe("the login agy would load", () => {
  const personal = "/home/someone/.gemini/antigravity-cli/antigravity-oauth-token";
  const own = "/data/antigravity-owned-home/.gemini/antigravity-cli/antigravity-oauth-token";

  it("reads the keyring's item, base64 under its prefix as on a Mac", async () => {
    const read = await readAgyLogin(
      places({
        keyring: async () =>
          value(`go-keyring-base64:${Buffer.from(store()).toString("base64")}\n`),
      }),
    );
    expect(read).toMatchObject({ found: { refreshToken: REFRESH, email: "someone@example.com" } });
  });

  it("falls back to agy's file, the newer one where agy left its marker", async () => {
    expect(await readAgyLogin(places({ files: { [personal]: value(store()) } }))).toMatchObject({
      found: { refreshToken: REFRESH },
    });
    expect(
      await agyLoginFile("/home/someone/.gemini", async (path) =>
        path.endsWith("antigravity-oauth-token-unified-session"),
      ),
    ).toBe("/home/someone/.gemini/antigravity-cli/antigravity-oauth-token-unified");
    expect(await agyLoginFile("/home/someone/.gemini", async () => false)).toBe(personal);
  });

  it("takes, of the keyring and the files, the one agy refreshed last", async () => {
    const newer = `newer-refresh-${"n".repeat(24)}`;
    const read = await readAgyLogin(
      places({
        keyring: async () => value(store({ expiry: "2026-12-14T09:00:00Z" })),
        files: {
          [personal]: value(store({ expiry: "2026-12-14T08:00:00Z" })),
          [own]: value(store({ refresh: newer, expiry: "2026-12-14T11:00:00Z" })),
        },
      }),
    );
    expect(read).toMatchObject({ found: { refreshToken: newer } });
  });

  it("stops at the keyring's no, or a failure it can't tell from one, with no file opened", async () => {
    for (const [answer, missing] of [
      [{ declined: true }, "declined"],
      [{ failed: true }, "unreadable"],
    ] as const) {
      const opened: Array<string> = [];
      const read = await readAgyLogin(
        places({
          keyring: async () => answer,
          // Valid logins in both places, which a fallback would find.
          file: async (path) => {
            opened.push(`file ${path}`);
            return value(store());
          },
          exists: async (path) => {
            opened.push(`exists ${path}`);
            return false;
          },
        }),
      );
      expect(read).toEqual({ missing });
      expect(opened).toEqual([]);
    }
  });

  it("stops at a Linux unlock the person dismissed, which secret-tool reports like no item, with no file opened", async () => {
    const opened: Array<string> = [];
    const locked = "[/org/freedesktop/secrets/collection/login/1]\nlabel = gemini\n";
    const read = await readAgyLogin(
      places({
        keyring: linuxKeyring(sequence([ran(1), ran(0, locked)]).run, {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus",
        }),
        file: async (path) => {
          opened.push(`file ${path}`);
          return value(store());
        },
        exists: async (path) => {
          opened.push(`exists ${path}`);
          return false;
        },
      }),
    );
    expect(read).toEqual({ missing: "declined" });
    expect(opened).toEqual([]);
  });

  it("says unreadable when something is there that isn't a login, and not found when nothing is", async () => {
    expect(await readAgyLogin(places({ keyring: async () => value("garbage") }))).toEqual({
      missing: "unreadable",
    });
    expect(await readAgyLogin(places({ keyring: async () => ({ failed: true }) }))).toEqual({
      missing: "unreadable",
    });
    expect(
      await readAgyLogin(
        places({
          keyring: async () => {
            throw new Error("boom");
          },
        }),
      ),
    ).toEqual({ missing: "unreadable" });
    expect(await readAgyLogin(places({}))).toEqual({ missing: "not-found" });
  });

  it("zeroes the bytes it read once it has read them", async () => {
    const bytes = Buffer.from(store());
    await readAgyLogin(places({ keyring: async () => ({ value: bytes }) }));
    expect(bytes.every((byte) => byte === 0)).toBe(true);
  });
});

const ran = (code: number | null, stdout = "", stderr = ""): ToolRun => ({
  code,
  stdout: Buffer.from(stdout),
  stderr: Buffer.from(stderr),
});

const runner = (answer: ToolRun) => {
  const calls: Array<{ file: string; args: ReadonlyArray<string>; env: NodeJS.ProcessEnv }> = [];
  const run: RunTool = async (file, args, options) => {
    calls.push({ file, args, env: options.env });
    return answer;
  };
  return { run, calls };
};

const sequence = (answers: Array<ToolRun>) => {
  const calls: Array<{ file: string; args: ReadonlyArray<string> }> = [];
  const run: RunTool = async (file, args) => {
    calls.push({ file, args });
    return answers.shift() ?? { missing: true };
  };
  return { run, calls };
};

describe("the keyring on each OS, through a fake runner", () => {
  it("macOS asks /usr/bin/security for the gemini item and nothing else", async () => {
    const { run, calls } = runner(ran(0, "go-keyring-base64:e30=\n"));
    expect(await macKeyring(run, "/Users/someone")()).toEqual(value("go-keyring-base64:e30=\n"));
    expect(calls).toEqual([
      {
        file: "/usr/bin/security",
        args: ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
        env: { HOME: "/Users/someone", PATH: "/usr/bin:/bin" },
      },
    ]);
  });

  it("macOS: not found is none, the person's or macOS's no is declined, other faults fail", async () => {
    expect(await macKeyring(runner(ran(44)).run, "/h")()).toEqual(NONE);
    expect(await macKeyring(runner(ran(128)).run, "/h")()).toEqual({ declined: true });
    expect(await macKeyring(runner(ran(51)).run, "/h")()).toEqual({ declined: true });
    expect(await macKeyring(runner(ran(1)).run, "/h")()).toEqual({ failed: true });
    expect(await macKeyring(runner(ran(null)).run, "/h")()).toEqual({ failed: true });
    expect(await macKeyring(runner({ missing: true }).run, "/h")()).toEqual({ failed: true });
  });

  it("Windows reads the gemini:antigravity credential through PowerShell by full path", async () => {
    const { run, calls } = runner(ran(0, `ok:${Buffer.from("{}").toString("base64")}`));
    expect(await windowsKeyring(run, { SystemRoot: "D:\\Windows" })()).toEqual(value("{}"));
    expect(calls[0]?.file).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    const script = Buffer.from(String(calls[0]?.args.at(-1)), "base64").toString("utf16le");
    expect(script).toBe(WINDOWS_CREDENTIAL_SCRIPT);
    expect(script).toContain("Read('gemini:antigravity')");
    expect(script).toContain('EntryPoint = "CredReadW"');
    // An empty credential is a failure, never a copy from nowhere.
    expect(script).toContain("c.CredentialBlobSize == 0 || c.CredentialBlob == IntPtr.Zero");
    // An empty SystemRoot falls back to the default, never to a path relative to the cwd.
    const blank = runner(ran(0, "none"));
    await windowsKeyring(blank.run, { SystemRoot: "" })();
    expect(blank.calls[0]?.file).toBe(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(await windowsKeyring(runner(ran(0, "none")).run, {})()).toEqual(NONE);
    expect(await windowsKeyring(runner(ran(0, "fail")).run, {})()).toEqual({ failed: true });
    expect(await windowsKeyring(runner(ran(1, "none")).run, {})()).toEqual({ failed: true });
  });

  it("Linux asks secret-tool only on a session bus, and goes to the file without one", async () => {
    const found = runner(ran(0, "{}"));
    const bus = { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1/bus" };
    expect(
      await linuxKeyring(found.run, {
        ...bus,
        HOME: "/home/someone",
        PATH: "/home/someone/bin:/usr/bin",
        LD_PRELOAD: "/tmp/synthetic.so",
        SOME_TOKEN: "synthetic",
      })(),
    ).toEqual(value("{}"));
    // It runs with the session's own few variables, and a PATH of the system's alone.
    expect(found.calls[0]).toEqual({
      file: "/usr/bin/secret-tool",
      args: ["lookup", "service", "gemini", "username", "antigravity"],
      env: { ...bus, HOME: "/home/someone", PATH: "/usr/bin:/bin" },
    });
    const none = runner(ran(0, "{}"));
    expect(await linuxKeyring(none.run, {})()).toEqual(NONE);
    expect(none.calls).toEqual([]);
    expect(await linuxKeyring(runner({ missing: true }).run, bus)()).toEqual(NONE);
    // An exit with nothing said is an item not there only when a search, which never unlocks,
    // lists none; one it lists is locked, and the person dismissed its unlock: a no.
    const absent = sequence([ran(1), ran(0)]);
    expect(await linuxKeyring(absent.run, bus)()).toEqual(NONE);
    expect(absent.calls.map((each) => each.args)).toEqual([
      ["lookup", "service", "gemini", "username", "antigravity"],
      ["search", "--all", "service", "gemini", "username", "antigravity"],
    ]);
    const locked = "[/org/freedesktop/secrets/collection/login/1]\nlabel = gemini\n";
    for (const [search, why] of [
      [ran(0, locked), "a locked item"],
      [ran(1, "", "secret-tool: error"), "a failed search"],
      [ran(null), "a search cut short"],
      [{ missing: true }, "no search"],
    ] as const)
      expect(await linuxKeyring(sequence([ran(1), search]).run, bus)(), why).toEqual({
        declined: true,
      });
    // No Secret Service on the bus, in D-Bus's own words: agy uses its file.
    for (const said of [
      "secret-tool: The name org.freedesktop.secrets was not provided by any .service files",
      "GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown: The name is not activatable",
    ])
      expect(await linuxKeyring(runner(ran(1, "", said)).run, bus)(), said).toEqual(NONE);
    // A dismissed prompt, in any language, and any other failure, are a no.
    for (const said of ["Prompt dismissed", "Invite rejetée", "secret-tool: Cannot unlock"])
      expect(await linuxKeyring(runner(ran(1, "", said)).run, bus)(), said).toEqual({
        declined: true,
      });
    expect(await linuxKeyring(runner(ran(null)).run, bus)()).toEqual({ declined: true });
  });
});

describe("agy's file", () => {
  let base: string;
  beforeEach(async () => {
    base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "gram-agy-file-")));
  });
  afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true });
  });

  it("is read when it is a plain file of the person's own", async () => {
    const path = join(base, "antigravity-oauth-token");
    await fs.writeFile(path, store(), { mode: 0o600 });
    expect(await readOwnFile(path)).toEqual(value(store()));
  });

  it("is none when absent, and refused through a link, as a folder or when too big", async () => {
    expect(await readOwnFile(join(base, "absent"))).toEqual(NONE);
    const real = join(base, "real");
    await fs.writeFile(real, store(), { mode: 0o600 });
    const link = join(base, "link");
    await fs.symlink(real, link);
    expect(await readOwnFile(link)).toEqual({ failed: true });
    await fs.mkdir(join(base, "folder"));
    expect(await readOwnFile(join(base, "folder"))).toEqual({ failed: true });
    const big = join(base, "big");
    await fs.writeFile(big, Buffer.alloc(AGY_STORE_MOST_BYTES + 1, 0x20));
    expect(await readOwnFile(big)).toEqual({ failed: true });
  });
});
