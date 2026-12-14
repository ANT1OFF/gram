import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import { windowsPowerShell } from "../fonts/main.ts";

/**
 * Reads the Antigravity CLI's (`agy`) own login on this computer, where `agy` itself would load
 * it, for a hosted site's `sendAgentLogin` (`agent-login.ts`): the OS keyring's item first
 * (service `gemini`, account `antigravity`, as the `go-keyring` library names it on every OS), then
 * `agy`'s file, and of those that hold one, the one `agy` refreshed last. It never writes to the
 * keyring or a file, never asks the OS to change an item's access, never runs `agy`, and keeps
 * nothing: the caller gets the few fields an import sends and the account it names, once.
 */

/** A login as `agy` keeps it, read down to what an import needs. */
export interface AgyLogin {
  readonly refreshToken: string;
  /** `Bearer`, as `golang.org/x/oauth2` writes it. */
  readonly tokenType: "Bearer";
  /** `consumer` for a personal Google account. */
  readonly authMethod: string;
  /**
   * The account's address, as the store names it, when it is one: shown to the person and told to
   * the page on success, never sent. A login without one is never sent either.
   */
  readonly email?: string;
  /** When its access token ends, in ms since the epoch; -Infinity when the store says not. */
  readonly expiry: number;
}

export type AgyRead =
  | { readonly found: AgyLogin }
  | { readonly missing: "not-found" | "unreadable" | "declined" };

/** What one place answered: its bytes, nothing there, the OS or the person refused, or a fault. */
export type AgySource =
  | { readonly value: Buffer }
  | { readonly none: true }
  | { readonly declined: true }
  | { readonly failed: true };

const NONE: AgySource = { none: true };
const DECLINED: AgySource = { declined: true };
const FAILED: AgySource = { failed: true };

/** The most a store may be: a login is a few hundred bytes. */
export const AGY_STORE_MOST_BYTES = 64 * 1024;

/** The keyring item `agy` keeps its login in, by `go-keyring`'s names. */
export const AGY_KEYRING_SERVICE = "gemini";
export const AGY_KEYRING_ACCOUNT = "antigravity";

const BASE64_PREFIX = "go-keyring-base64:";
const HEX_PREFIX = "go-keyring-encoded:";

/**
 * A keyring value as `go-keyring` reads it back: base64 under `go-keyring-base64:`, hex under
 * `go-keyring-encoded:`, otherwise as it is. Undefined when a prefix's text isn't what it says.
 */
export const decodeKeyringValue = (raw: Buffer): Buffer | undefined => {
  const text = raw.toString("utf8").replace(/\r?\n$/u, "");
  if (text.startsWith(BASE64_PREFIX)) {
    const rest = text.slice(BASE64_PREFIX.length);
    return /^[A-Za-z0-9+/]*={0,2}$/u.test(rest) && rest.length % 4 === 0
      ? Buffer.from(rest, "base64")
      : undefined;
  }
  if (text.startsWith(HEX_PREFIX)) {
    const rest = text.slice(HEX_PREFIX.length);
    return /^(?:[0-9a-fA-F]{2})*$/u.test(rest) ? Buffer.from(rest, "hex") : undefined;
  }
  return Buffer.from(text, "utf8");
};

const REFRESH_TOKEN = /^[\x21-\x7e]{20,2048}$/u;
const WORD = /^[\x21-\x7e]{1,64}$/u;
/**
 * An address as the hosted site's own form takes one, and so as this app shows one, with each
 * label of its domain ending in a letter or digit, as SMTP has it.
 */
export const EMAIL =
  /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/u;

const field = (record: unknown, name: string): unknown => {
  if (typeof record !== "object" || record === null) return undefined;
  const value: unknown = Object.getOwnPropertyDescriptor(record, name)?.value;
  return value;
};

/**
 * `agy`'s store, `{token: {refresh_token, token_type, expiry, …}, auth_method, id_token_email,
 * …}`, read down to an `AgyLogin`, or undefined when it isn't one an import could send: no refresh
 * token of the shape Google issues, a token type other than Bearer, or no method.
 */
export const parseAgyStore = (bytes: Buffer): AgyLogin | undefined => {
  if (bytes.length === 0 || bytes.length > AGY_STORE_MOST_BYTES) return undefined;
  let store: unknown;
  try {
    store = JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
  const token = field(store, "token");
  const refreshToken = field(token, "refresh_token");
  const tokenType = field(token, "token_type");
  const authMethod = field(store, "auth_method");
  if (typeof refreshToken !== "string" || !REFRESH_TOKEN.test(refreshToken)) return undefined;
  if (typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer") return undefined;
  if (typeof authMethod !== "string" || !WORD.test(authMethod)) return undefined;
  const email = field(store, "id_token_email");
  const expiry = field(token, "expiry");
  const ends = typeof expiry === "string" ? Date.parse(expiry) : Number.NaN;
  return {
    refreshToken,
    tokenType: "Bearer",
    authMethod,
    ...(typeof email === "string" && email.length <= 254 && EMAIL.test(email) ? { email } : {}),
    expiry: Number.isFinite(ends) ? ends : Number.NEGATIVE_INFINITY,
  };
};

/** The places `agy` keeps a login, for one computer. */
export interface AgyPlaces {
  /** The keyring item, read as the OS keyring answers. */
  readonly keyring: () => Promise<AgySource>;
  /** A file's bytes, read without following a link, only when it is the person's own. */
  readonly file: (path: string) => Promise<AgySource>;
  /** Whether a path is there (the marker `agy` leaves beside its newer file). */
  readonly exists: (path: string) => Promise<boolean>;
  /**
   * The `agy` config folders whose file may hold the login: the person's `~/.gemini`, and the one
   * Gram runs `agy` on, which keeps a copy of the person's file where there is no keyring.
   */
  readonly geminiDirs: ReadonlyArray<string>;
}

const LEGACY_FILE = "antigravity-oauth-token";
const UNIFIED_FILE = `${LEGACY_FILE}-unified`;
const UNIFIED_MARKER = `${UNIFIED_FILE}-session`;

/** The file `agy` keeps its login in, in one config folder: the newer one where its marker is. */
export const agyLoginFile = async (
  geminiDir: string,
  exists: (path: string) => Promise<boolean>,
): Promise<string> => {
  const folder = join(geminiDir, "antigravity-cli");
  return join(folder, (await exists(join(folder, UNIFIED_MARKER))) ? UNIFIED_FILE : LEGACY_FILE);
};

/**
 * The login `agy` would load on this computer: of the keyring item and the files, the one whose
 * access token ends last, the one `agy` refreshed last. The keyring is asked first, and only its
 * plain "nothing here" lets the files be read: when the person or the OS said no, it is `declined`
 * and when the keyring failed in a way it can't tell apart from a no, `unreadable`, either way with
 * no file opened. Otherwise `unreadable` when something is there but isn't a login, and
 * `not-found` when nothing is.
 */
export const readAgyLogin = async (places: AgyPlaces): Promise<AgyRead> => {
  const keyring = await places.keyring().catch(() => FAILED);
  if ("declined" in keyring) return { missing: "declined" };
  if ("failed" in keyring) return { missing: "unreadable" };
  const answers: Array<{ readonly answer: AgySource; readonly keyring: boolean }> = [
    { answer: keyring, keyring: true },
  ];
  for (const dir of places.geminiDirs) {
    const path = await agyLoginFile(dir, (at) => places.exists(at).catch(() => false));
    answers.push({ answer: await places.file(path).catch(() => FAILED), keyring: false });
  }
  let best: AgyLogin | undefined;
  let unreadable = false;
  for (const { answer, keyring: fromKeyring } of answers) {
    if ("failed" in answer || "declined" in answer) unreadable = true;
    if (!("value" in answer)) continue;
    const decoded = fromKeyring ? decodeKeyringValue(answer.value) : answer.value;
    const login = decoded === undefined ? undefined : parseAgyStore(decoded);
    decoded?.fill(0);
    answer.value.fill(0);
    if (login === undefined) unreadable = true;
    else if (best === undefined || login.expiry > best.expiry) best = login;
  }
  if (best !== undefined) return { found: best };
  return { missing: unreadable ? "unreadable" : "not-found" };
};

/** What a tool run answered: its exit code (null when stopped) and output, or that it never ran. */
export type ToolRun =
  | { readonly code: number | null; readonly stdout: Buffer; readonly stderr: Buffer }
  | { readonly missing: true };

export type RunTool = (
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
) => Promise<ToolRun>;

/** Runs `file` with `args`, no shell, its output kept in memory and capped. */
export const runTool: RunTool = (file, args, options) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        encoding: "buffer",
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: AGY_STORE_MOST_BYTES * 2,
        windowsHide: true,
        shell: false,
      },
      (error, stdout, stderr) => {
        const code: unknown = error?.code;
        if (code === "ENOENT") return resolve({ missing: true });
        resolve({
          code: error === null ? 0 : typeof code === "number" ? code : null,
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0),
          stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.alloc(0),
        });
      },
    );
  });

const KEYRING_WAIT_MS = 120_000;

/**
 * macOS: the Keychain's generic password through `/usr/bin/security`, the tool `go-keyring`
 * itself reads and writes through, so the item's access list already names it. Exit 44 is
 * `errSecItemNotFound`; 128 (`errSecUserCanceled`) and 51 (`errSecAuthFailed`) are the person or
 * macOS saying no. Any other failure stops the read too: it can't be told apart from a no.
 */
export const macKeyring = (run: RunTool, home: string) => async (): Promise<AgySource> => {
  const ran = await run(
    "/usr/bin/security",
    ["find-generic-password", "-s", AGY_KEYRING_SERVICE, "-a", AGY_KEYRING_ACCOUNT, "-w"],
    { env: { HOME: home, PATH: "/usr/bin:/bin" }, timeoutMs: KEYRING_WAIT_MS },
  );
  if ("missing" in ran) return FAILED;
  ran.stderr.fill(0);
  if (ran.code === 0) return { value: ran.stdout };
  ran.stdout.fill(0);
  if (ran.code === 44) return NONE;
  if (ran.code === 128 || ran.code === 51) return DECLINED;
  return FAILED;
};

/**
 * Windows: the generic credential `gemini:antigravity` (`CredReadW`, which doesn't prompt for the
 * signed-in user's own credential), through Windows PowerShell by full path. It prints `none`, or
 * `ok:` and the credential's bytes in base64, or `fail`. A value `go-keyring` split across several
 * credentials isn't joined: it reads as no login.
 */
export const WINDOWS_CREDENTIAL_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class GramAgentCredential {
  [StructLayout(LayoutKind.Sequential)]
  private struct Credential {
    public UInt32 Flags; public UInt32 Type; public IntPtr TargetName; public IntPtr Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize; public IntPtr CredentialBlob; public UInt32 Persist;
    public UInt32 AttributeCount; public IntPtr Attributes; public IntPtr TargetAlias; public IntPtr UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, UInt32 type, UInt32 flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr credential);
  public static string Read(string target) {
    IntPtr found;
    if (!CredRead(target, 1, 0, out found)) return Marshal.GetLastWin32Error() == 1168 ? "none" : "fail";
    try {
      Credential c = (Credential)Marshal.PtrToStructure(found, typeof(Credential));
      if (c.CredentialBlobSize == 0 || c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize > 65536) return "fail";
      byte[] blob = new byte[c.CredentialBlobSize];
      Marshal.Copy(c.CredentialBlob, blob, 0, (int)c.CredentialBlobSize);
      string text = "ok:" + Convert.ToBase64String(blob);
      Array.Clear(blob, 0, blob.Length);
      return text;
    } finally { CredFree(found); }
  }
}
"@
[Console]::Out.Write([GramAgentCredential]::Read('${AGY_KEYRING_SERVICE}:${AGY_KEYRING_ACCOUNT}'))
`;

export const windowsKeyring =
  (run: RunTool, env: NodeJS.ProcessEnv) => async (): Promise<AgySource> => {
    const ran = await run(
      windowsPowerShell(env),
      [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(WINDOWS_CREDENTIAL_SCRIPT, "utf16le").toString("base64"),
      ],
      { env, timeoutMs: KEYRING_WAIT_MS },
    );
    if ("missing" in ran) return FAILED;
    ran.stderr.fill(0);
    const text = ran.code === 0 ? ran.stdout.toString("latin1").trim() : "fail";
    ran.stdout.fill(0);
    if (text === "none") return NONE;
    const base64 = text.startsWith("ok:") ? text.slice(3) : undefined;
    if (base64 === undefined || !/^[A-Za-z0-9+/]*={0,2}$/u.test(base64)) return FAILED;
    return { value: Buffer.from(base64, "base64") };
  };

const DBUS_SAYS_NO_SECRET_SERVICE =
  /org\.freedesktop\.DBus\.Error\.(?:ServiceUnknown|NameHasNoOwner|Spawn\.[A-Za-z]+)|org\.freedesktop\.secrets was not provided/u;

const LINUX_ITEM = ["service", AGY_KEYRING_SERVICE, "username", AGY_KEYRING_ACCOUNT];

const LINUX_SESSION = [
  "HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "XDG_RUNTIME_DIR",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "LANG",
];

/**
 * Linux: the Secret Service item through `secret-tool lookup`. A locked collection asks the person
 * to unlock it, as it would for `agy`. Without `secret-tool`, a session bus or a Secret Service on
 * it (told by D-Bus's own error names, which no language changes), `agy` uses its file, and so
 * does this. An exit with nothing said is either no item or an unlock the person dismissed, which
 * `secret-tool` reports alike; `secret-tool search --all`, which never unlocks and so never asks,
 * then tells them apart: no item listed is an item not there, and anything else is taken as a no,
 * as is any other failure, a dismissed prompt in whatever language among them.
 */
export const linuxKeyring =
  (run: RunTool, env: NodeJS.ProcessEnv) => async (): Promise<AgySource> => {
    if ((env["DBUS_SESSION_BUS_ADDRESS"] ?? "") === "") return NONE;
    const session = LINUX_SESSION.flatMap((name) => {
      const value = env[name];
      return value === undefined ? [] : [[name, value] as const];
    });
    const secretTool = (args: ReadonlyArray<string>) =>
      run("/usr/bin/secret-tool", [...args, ...LINUX_ITEM], {
        env: { ...Object.fromEntries(session), PATH: "/usr/bin:/bin" },
        timeoutMs: KEYRING_WAIT_MS,
      });
    const ran = await secretTool(["lookup"]);
    if ("missing" in ran) return NONE;
    const said = ran.stderr.toString("utf8").trim();
    ran.stderr.fill(0);
    if (ran.code === 0 && ran.stdout.length > 0) return { value: ran.stdout };
    ran.stdout.fill(0);
    if (DBUS_SAYS_NO_SECRET_SERVICE.test(said)) return NONE;
    if (ran.code !== 1 || said !== "") return DECLINED;
    const listed = await secretTool(["search", "--all"]);
    if ("missing" in listed) return DECLINED;
    const none = listed.code === 0 && listed.stdout.toString("latin1").trim() === "";
    listed.stdout.fill(0);
    listed.stderr.fill(0);
    return none ? NONE : DECLINED;
  };

/**
 * A login file's bytes, opened without following a link and without waiting on a pipe, only when
 * it is a plain file of at most `AGY_STORE_MOST_BYTES` and, where the OS says, the person's own.
 */
export const readOwnFile = async (path: string): Promise<AgySource> => {
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    const facts = await handle.stat();
    const own = process.getuid === undefined || facts.uid === process.getuid();
    if (!facts.isFile() || !own || facts.size > AGY_STORE_MOST_BYTES) return FAILED;
    const bytes = Buffer.alloc(AGY_STORE_MOST_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > AGY_STORE_MOST_BYTES) {
      bytes.fill(0);
      return FAILED;
    }
    const value = Buffer.from(bytes.subarray(0, bytesRead));
    bytes.fill(0);
    return { value };
  } catch (error) {
    const code: unknown =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code === "ENOENT" ? NONE : FAILED;
  } finally {
    await handle?.close().catch(() => undefined);
  }
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await fs.lstat(path);
    return true;
  } catch {
    return false;
  }
};

/** Where `agy` keeps its login on `platform`, read with the OS's own tools. */
export const agyPlaces = (options: {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** The folder Gram runs `agy` on (`agy acp --gemini-dir`), if it has one. */
  readonly ownGeminiDir?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly run?: RunTool;
}): AgyPlaces => {
  const run = options.run ?? runTool;
  const keyring =
    options.platform === "darwin"
      ? macKeyring(run, options.home)
      : options.platform === "win32"
        ? windowsKeyring(run, options.env)
        : linuxKeyring(run, options.env);
  return {
    keyring,
    file: readOwnFile,
    exists,
    geminiDirs: [
      join(options.home, ".gemini"),
      ...(options.ownGeminiDir === undefined ? [] : [options.ownGeminiDir]),
    ],
  };
};
