import type { SubscriptionLimitReport, SubscriptionLimitWindow } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

const object = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

const GEMINI_GROUP = /^gemini models$/i;
const KNOWN_TSV_POOLS = /^(?:gemini models|claude and gpt models)$/i;
const GEMINI_BUCKETS: ReadonlySet<string> = new Set(["gemini-5h", "gemini-weekly"]);

const ALLOWED_POSIX_KEYS: ReadonlySet<string> = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "TZ",
  "TERM",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  "LC_ADDRESS",
  "LC_IDENTIFICATION",
  "LC_MEASUREMENT",
  "LC_NAME",
  "LC_PAPER",
  "LC_TELEPHONE",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "all_proxy",
]);

const WINDOWS_CANONICAL_KEYS: Readonly<Record<string, string>> = {
  path: "PATH",
  home: "HOME",
  user: "USER",
  tmpdir: "TMPDIR",
  temp: "TEMP",
  tmp: "TMP",
  tz: "TZ",
  term: "TERM",
  lang: "LANG",
  language: "LANGUAGE",
  lc_all: "LC_ALL",
  lc_ctype: "LC_CTYPE",
  lc_collate: "LC_COLLATE",
  lc_messages: "LC_MESSAGES",
  lc_monetary: "LC_MONETARY",
  lc_numeric: "LC_NUMERIC",
  lc_time: "LC_TIME",
  ssl_cert_file: "SSL_CERT_FILE",
  ssl_cert_dir: "SSL_CERT_DIR",
  node_extra_ca_certs: "NODE_EXTRA_CA_CERTS",
  node_use_system_ca: "NODE_USE_SYSTEM_CA",
  http_proxy: "HTTP_PROXY",
  https_proxy: "HTTPS_PROXY",
  no_proxy: "NO_PROXY",
  all_proxy: "ALL_PROXY",
  systemroot: "SystemRoot",
  windir: "WINDIR",
  comspec: "ComSpec",
  pathext: "PATHEXT",
  userprofile: "USERPROFILE",
  appdata: "APPDATA",
  localappdata: "LOCALAPPDATA",
  homedrive: "HOMEDRIVE",
  homepath: "HOMEPATH",
  programdata: "PROGRAMDATA",
  programfiles: "ProgramFiles",
  "programfiles(x86)": "ProgramFiles(x86)",
};

const PROXY_URL_KEYS: ReadonlySet<string> = new Set(["http_proxy", "https_proxy", "all_proxy"]);

const hasProxyCredentials = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  try {
    const parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`,
    );
    return parsed.username !== "" || parsed.password !== "";
  } catch {
    return trimmed.includes("@");
  }
};

/**
 * Minimal allowlisted environment for `agy --version` and `agy usage --json`.
 * Forwards only explicit runtime, POSIX locale, desktop-keyring, TLS, and unauthenticated proxy
 * variables, excluding API keys, gateway tokens, authenticated proxy URLs, arbitrary `LC_*` names,
 * and inherited Antigravity config overrides. Canonicalizes Windows keys case-insensitively (such
 * as `Path` → `PATH`) and disables CLI auto-update.
 */
export const antigravityUsageEnv = (
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> => {
  const out: Record<string, string> = {};
  const isWin = platform === "win32";
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    const targetKey = isWin
      ? WINDOWS_CANONICAL_KEYS[lower]
      : ALLOWED_POSIX_KEYS.has(key)
        ? key
        : undefined;
    if (targetKey === undefined) continue;
    if (PROXY_URL_KEYS.has(lower) && hasProxyCredentials(value)) continue;
    if (isWin && targetKey === "PATH" && out["PATH"] !== undefined && value === "") continue;
    out[targetKey] = value;
  }
  out["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true";
  return out;
};

/** First Antigravity CLI release with `agy usage --json`. */
export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const VERSION_LINE =
  /^(?:(?:agy|antigravity)(?:\s+version)?\s+)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?(?:\s+\([^)]*\))?$/i;

const parseVersionDetail = (
  output: string,
):
  | { readonly version: readonly [number, number, number]; readonly prerelease: boolean }
  | undefined => {
  const firstLine = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  if (firstLine === undefined) return undefined;
  const match = VERSION_LINE.exec(firstLine);
  if (match === null) return undefined;
  return {
    version: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] !== undefined,
  };
};

/** Extracts an anchored `major.minor.patch` tuple from `agy --version` output, or `undefined`. */
export const parseAntigravityVersion = (
  output: string,
): readonly [number, number, number] | undefined => parseVersionDetail(output)?.version;

const isReleaseAtLeast1Dot = (versionOutput: string, least: number): boolean => {
  const detail = parseVersionDetail(versionOutput);
  if (detail === undefined) return false;
  const [major, minor, patch] = detail.version;
  if (major !== 1) return major > 1;
  if (minor !== least) return minor > least;
  return patch > 0 || !detail.prerelease;
};

/**
 * Whether `agy --version` or ACP `agentInfo.version` meets `1.5.0`, the first Antigravity CLI
 * release whose `agy acp` supports mid-turn steering via concurrent `session/prompt`.
 * Rejects prereleases of 1.5.0 (e.g. `1.5.0-rc.1`) and unanchored version triples.
 */
export const supportsAntigravitySteering = (versionOutput: string): boolean =>
  isReleaseAtLeast1Dot(versionOutput, 5);

/**
 * Whether `agy acp` of this version puts every command and MCP call to Gram first outside its auto
 * mode, its subagents' and workflows' included: checked on 1.6.0 by running it.
 */
export const asksBeforeEveryCall = (versionOutput: string): boolean =>
  isReleaseAtLeast1Dot(versionOutput, 6);

/**
 * Whether `agy --version` output strictly meets `ANTIGRAVITY_USAGE_MIN_VERSION` (1.5.22).
 * Rejects prereleases of 1.5.22 (e.g. `1.5.22-rc.1`) and unanchored/unrelated version triples.
 */
export const supportsAntigravityUsage = (versionOutput: string): boolean => {
  const detail = parseVersionDetail(versionOutput);
  if (detail === undefined) return false;
  const [major, minor, patch] = detail.version;
  if (major > 1) return true;
  if (major < 1) return false;
  if (minor > 5) return true;
  if (minor < 5) return false;
  if (patch > 22) return true;
  return patch === 22 && !detail.prerelease;
};

const windowOf = (raw: string | undefined): SubscriptionLimitWindow | undefined => {
  if (raw === undefined) return undefined;
  switch (raw.trim().toLowerCase()) {
    case "5h":
    case "five_hour":
    case "five hour limit remaining":
      return "five_hour";
    case "weekly":
    case "seven_day":
    case "weekly limit remaining":
      return "seven_day";
    default:
      return undefined;
  }
};

const parseResetAt = (raw: unknown): number | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
};

const reportOf = (
  window: SubscriptionLimitWindow,
  utilization: number,
  resetsAt: number | undefined,
  quota = "gemini",
): SubscriptionLimitReport => {
  const clamped = Math.min(1, Math.max(0, utilization));
  const normalized = clamped === 0 ? 0 : clamped;
  return {
    status: normalized >= 1 ? "rejected" : "allowed",
    window,
    quota,
    scope: "models",
    utilization: normalized,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
};

const parseUsageRows = (
  text: string,
  includeThirdParty = false,
): {
  readonly recognized: boolean;
  readonly malformedKnown: boolean;
  readonly reports: ReadonlyArray<SubscriptionLimitReport>;
} => {
  const seen = new Set<string>();
  const reports: Array<SubscriptionLimitReport> = [];
  let recognized = false;
  let malformedKnown = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const cols = rawLine.split("\t");
    if (cols.length < 3) continue;
    const pool = cols[0]?.trim() ?? "";
    const knownPool = KNOWN_TSV_POOLS.test(pool);
    const window = windowOf(cols[1]);
    const percentMatch = /^(\d+(?:\.\d+)?)%$/.exec(cols[2]?.trim() ?? "");
    const remaining = percentMatch === null ? Number.NaN : Number(percentMatch[1]);
    const validPercent =
      percentMatch !== null && Number.isFinite(remaining) && remaining >= 0 && remaining <= 100;
    if (GEMINI_GROUP.test(pool) && window !== undefined && !validPercent) {
      malformedKnown = true;
      continue;
    }
    if (!validPercent) continue;
    if (knownPool && window !== undefined) recognized = true;
    const quota = GEMINI_GROUP.test(pool) ? "gemini" : "3p";
    if (
      !knownPool ||
      (quota === "3p" && !includeThirdParty) ||
      window === undefined ||
      seen.has(quota + window)
    )
      continue;
    const resetsAt = parseResetAt(cols[3]);
    seen.add(quota + window);
    reports.push(reportOf(window, (100 - remaining) / 100, resetsAt, quota));
  }
  return { recognized, malformedKnown, reports };
};

/**
 * Parses `agy usage` tab-separated rows (`pool\twindow\tpercent%\tresetIso`).
 * Keeps only the `Gemini Models` pool's 5-hour and weekly windows; third-party pools
 * ("Claude and GPT models"), lookalike pools, unknown windows, and malformed rows are ignored.
 */
export function parseAntigravityUsageText(text: string): ReadonlyArray<SubscriptionLimitReport> {
  return parseUsageRows(text).reports;
}

const envelopeDiagnostic = (envelope: Record<string, unknown>): string => {
  const parts: Array<string> = [];
  const push = (value: unknown) => {
    if (typeof value === "string" && value.trim() !== "") parts.push(value.trim());
  };
  push(envelope["error"]);
  push(object(envelope["error"])["message"]);
  push(envelope["message"]);
  push(envelope["response"]);
  return parts.join("\n");
};

/** Outcome of parsing `agy usage --json` stdout, separating valid snapshots from read failures. */
export type AntigravityUsageParseResult =
  | { readonly ok: true; readonly reports: ReadonlyArray<SubscriptionLimitReport> }
  | {
      readonly ok: false;
      readonly reason: "signed-out" | "unsupported" | "billed-turn" | "invalid";
      readonly detail: string;
    };

/**
 * Parses the structured JSON envelope from `agy usage --json`, distinguishing authoritative
 * snapshots (including an authoritative empty `groups: []`) from malformed buckets/rows,
 * signed-out envelopes, unsupported commands, or billed model-turn responses.
 */
export function parseAntigravityUsageJsonResult(
  raw: unknown,
  includeThirdParty = false,
): AntigravityUsageParseResult {
  if (!Predicate.isObject(raw)) {
    return { ok: false, reason: "invalid", detail: "non-object JSON envelope" };
  }
  const envelope = raw;
  const turns = envelope["num_turns"];
  if (typeof turns === "number" && turns > 0) {
    return { ok: false, reason: "billed-turn", detail: "CLI executed a model turn" };
  }
  const diagnostic = envelopeDiagnostic(envelope);
  if (envelope["status"] !== "SUCCESS") {
    if (isAntigravitySignedOut(diagnostic)) {
      return { ok: false, reason: "signed-out", detail: diagnostic };
    }
    if (isAntigravityUsageUnsupported(diagnostic)) {
      return { ok: false, reason: "unsupported", detail: diagnostic };
    }
    return { ok: false, reason: "invalid", detail: diagnostic || "unsuccessful status" };
  }
  const command = object(envelope["command"]);
  const data = object(command["data"]);
  const groups = data["groups"];
  if (command["name"] === "usage" && Array.isArray(groups)) {
    const seen = new Set<string>();
    const reports: Array<SubscriptionLimitReport> = [];
    for (const entry of groups) {
      const groupName =
        Predicate.isObject(entry) && typeof entry["name"] === "string" ? entry["name"].trim() : "";
      const thirdPartyGroup = /^claude and gpt models$/i.test(groupName);
      if (!Predicate.isObject(entry) || !Array.isArray(entry["buckets"])) {
        if (thirdPartyGroup) continue;
        return { ok: false, reason: "invalid", detail: "malformed usage group entry" };
      }
      for (const item of entry["buckets"]) {
        if (!Predicate.isObject(item)) {
          if (thirdPartyGroup) continue;
          return { ok: false, reason: "invalid", detail: "malformed usage bucket entry" };
        }
        if (item["disabled"] === true) continue;
        const id = typeof item["id"] === "string" ? item["id"].trim() : "";
        const knownGeminiBucketId = id !== "" && GEMINI_BUCKETS.has(id.toLowerCase());
        const isGemini = id !== "" ? knownGeminiBucketId : GEMINI_GROUP.test(groupName);
        const thirdParty = id === "" ? thirdPartyGroup : /^3p-(5h|weekly)$/i.test(id);
        if (!isGemini && !(includeThirdParty && thirdParty)) continue;
        const quota = isGemini ? "gemini" : "3p";
        const window =
          windowOf(typeof item["window"] === "string" ? item["window"] : undefined) ??
          windowOf(typeof item["name"] === "string" ? item["name"] : undefined);
        if (window === undefined) {
          if (knownGeminiBucketId) {
            return { ok: false, reason: "invalid", detail: `malformed window on bucket ${id}` };
          }
          continue;
        }
        const remaining = item["remaining_fraction"];
        if (
          typeof remaining !== "number" ||
          !Number.isFinite(remaining) ||
          remaining < 0 ||
          remaining > 1
        ) {
          if (!isGemini) continue;
          return {
            ok: false,
            reason: "invalid",
            detail: `malformed remaining_fraction on Gemini ${window} bucket`,
          };
        }
        if (seen.has(quota + window)) continue;
        seen.add(quota + window);
        reports.push(reportOf(window, 1 - remaining, parseResetAt(item["reset_time"]), quota));
      }
    }
    return { ok: true, reports };
  }
  if (typeof envelope["response"] === "string") {
    if (isAntigravitySignedOut(envelope["response"])) {
      return { ok: false, reason: "signed-out", detail: envelope["response"].trim() };
    }
    const parsed = parseUsageRows(envelope["response"], includeThirdParty);
    if (parsed.malformedKnown) {
      return { ok: false, reason: "invalid", detail: "malformed Gemini usage row in response" };
    }
    if (parsed.recognized) return { ok: true, reports: parsed.reports };
    return { ok: false, reason: "invalid", detail: "response contained no recognized usage rows" };
  }
  return { ok: false, reason: "invalid", detail: "missing usage command data" };
}

/**
 * Parses the structured JSON envelope from `agy usage --json`.
 * Uses `command.data.groups[].buckets[]` for full-precision `remaining_fraction`, matching
 * documented Gemini pool identifiers (`Gemini Models`, `gemini-5h`, `gemini-weekly`) and ignoring
 * disabled, lookalike, or third-party pools.
 */
export function parseAntigravityUsageJson(raw: unknown): ReadonlyArray<SubscriptionLimitReport> {
  const result = parseAntigravityUsageJsonResult(raw);
  return result.ok ? result.reports : [];
}

/**
 * Parses `agy usage` stdout into a structured result, accepting either the `--json` envelope or
 * tab-separated text rows while distinguishing invalid or signed-out output from authoritative reads.
 */
export function parseAntigravityUsageOutput(
  output: string,
  includeThirdParty = false,
): AntigravityUsageParseResult {
  const trimmed = output.trim();
  if (trimmed === "") {
    return { ok: false, reason: "invalid", detail: "empty usage output" };
  }
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: "invalid", detail: "malformed JSON usage output" };
    }
    return parseAntigravityUsageJsonResult(parsed, includeThirdParty);
  }
  if (isAntigravitySignedOut(trimmed)) {
    return { ok: false, reason: "signed-out", detail: trimmed };
  }
  if (isAntigravityUsageUnsupported(trimmed)) {
    return { ok: false, reason: "unsupported", detail: trimmed };
  }
  const rows = parseUsageRows(output, includeThirdParty);
  if (rows.malformedKnown) {
    return { ok: false, reason: "invalid", detail: "malformed Gemini usage row" };
  }
  if (rows.recognized) return { ok: true, reports: rows.reports };
  return { ok: false, reason: "invalid", detail: "unrecognized usage output" };
}

/**
 * Parses `agy usage` output, accepting either the `--json` envelope or tab-separated text rows.
 */
export function antigravitySubscriptionLimits(
  output: string,
): ReadonlyArray<SubscriptionLimitReport> {
  const result = parseAntigravityUsageOutput(output);
  return result.ok ? result.reports : [];
}

/** Whether `agy usage` failed because the CLI has no Google sign-in. */
export const isAntigravitySignedOut = (output: string): boolean =>
  /please sign in|not logged in|sign in to view account usage/i.test(output);

/** Whether `agy` is too old to support the `usage` subcommand (pre-1.5.22). */
export const isAntigravityUsageUnsupported = (output: string): boolean =>
  /unexpected argument\s+"?usage"?|unknown command\s+"?usage"?|flag provided but not defined|unknown flag/i.test(
    output,
  );
