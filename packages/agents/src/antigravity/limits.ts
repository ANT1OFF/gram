import type { SubscriptionLimitReport, SubscriptionLimitWindow } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

const object = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

const GEMINI_GROUP = /^gemini models$/i;
const GEMINI_BUCKETS: ReadonlySet<string> = new Set(["gemini-5h", "gemini-weekly"]);

const ALLOWED_ENV_KEYS: ReadonlySet<string> = new Set([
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
  "SYSTEMROOT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "ComSpec",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "ProgramFiles",
  "ProgramFiles(x86)",
]);

const LOCALE_ENV = /^LC_[A-Z0-9_]+$/;

/**
 * Minimal allowlisted environment for `agy --version` and `agy usage --json`.
 * Forwards only runtime, locale, desktop-keyring, TLS, and proxy variables, excluding API keys,
 * gateway tokens, and inherited Antigravity config overrides, and disables CLI auto-update.
 */
export const antigravityUsageEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && (ALLOWED_ENV_KEYS.has(key) || LOCALE_ENV.test(key))) {
      out[key] = value;
    }
  }
  out["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true";
  return out;
};

/** First Antigravity CLI release with `agy usage --json`. */
export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

/** Extracts a `major.minor.patch` tuple from `agy --version` output, or `undefined`. */
export const parseAntigravityVersion = (
  output: string,
): readonly [number, number, number] | undefined => {
  const match = /\b(\d+)\.(\d+)\.(\d+)\b/.exec(output);
  if (match === null) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

/** Whether `agy --version` output meets `ANTIGRAVITY_USAGE_MIN_VERSION` (1.5.22). */
export const supportsAntigravityUsage = (versionOutput: string): boolean => {
  const parsed = parseAntigravityVersion(versionOutput);
  if (parsed === undefined) return false;
  const [major, minor, patch] = parsed;
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 22)));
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
): SubscriptionLimitReport => {
  const clamped = Math.min(1, Math.max(0, utilization));
  const normalized = clamped === 0 ? 0 : clamped;
  return {
    status: normalized >= 1 ? "rejected" : "allowed",
    window,
    quota: "gemini",
    scope: "models",
    utilization: normalized,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
};

const parseUsageRows = (
  text: string,
): { readonly recognized: boolean; readonly reports: ReadonlyArray<SubscriptionLimitReport> } => {
  const seen = new Set<SubscriptionLimitWindow>();
  const reports: Array<SubscriptionLimitReport> = [];
  let recognized = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const cols = rawLine.split("\t");
    if (cols.length < 3) continue;
    const pool = cols[0]?.trim() ?? "";
    const percentMatch = /^(\d+(?:\.\d+)?)%$/.exec(cols[2]?.trim() ?? "");
    if (pool === "" || percentMatch === null) continue;
    const remaining = Number(percentMatch[1]);
    if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100) continue;
    recognized = true;
    if (!GEMINI_GROUP.test(pool)) continue;
    const window = windowOf(cols[1]);
    if (window === undefined || seen.has(window)) continue;
    const resetsAt = parseResetAt(cols[3]);
    seen.add(window);
    reports.push(reportOf(window, (100 - remaining) / 100, resetsAt));
  }
  return { recognized, reports };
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
 * snapshots (including an authoritative empty snapshot) from malformed, signed-out, unsupported,
 * or model-turn responses.
 */
export function parseAntigravityUsageJsonResult(raw: unknown): AntigravityUsageParseResult {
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
    const seen = new Set<SubscriptionLimitWindow>();
    const reports: Array<SubscriptionLimitReport> = [];
    for (const entry of groups) {
      const group = object(entry);
      const groupName = typeof group["name"] === "string" ? group["name"].trim() : "";
      const buckets = group["buckets"];
      if (!Array.isArray(buckets)) continue;
      for (const item of buckets) {
        const bucket = object(item);
        if (bucket["disabled"] === true) continue;
        const id = typeof bucket["id"] === "string" ? bucket["id"].trim() : "";
        const isGemini =
          id !== "" ? GEMINI_BUCKETS.has(id.toLowerCase()) : GEMINI_GROUP.test(groupName);
        if (!isGemini) continue;
        const window =
          windowOf(typeof bucket["window"] === "string" ? bucket["window"] : undefined) ??
          windowOf(typeof bucket["name"] === "string" ? bucket["name"] : undefined);
        if (window === undefined || seen.has(window)) continue;
        const remaining = bucket["remaining_fraction"];
        if (
          typeof remaining !== "number" ||
          !Number.isFinite(remaining) ||
          remaining < 0 ||
          remaining > 1
        )
          continue;
        seen.add(window);
        reports.push(reportOf(window, 1 - remaining, parseResetAt(bucket["reset_time"])));
      }
    }
    return { ok: true, reports };
  }
  if (typeof envelope["response"] === "string") {
    if (isAntigravitySignedOut(envelope["response"])) {
      return { ok: false, reason: "signed-out", detail: envelope["response"].trim() };
    }
    const parsed = parseUsageRows(envelope["response"]);
    if (parsed.recognized) return { ok: true, reports: parsed.reports };
    return { ok: false, reason: "invalid", detail: "response contained no usage rows" };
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
export function parseAntigravityUsageOutput(output: string): AntigravityUsageParseResult {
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
    return parseAntigravityUsageJsonResult(parsed);
  }
  if (isAntigravitySignedOut(trimmed)) {
    return { ok: false, reason: "signed-out", detail: trimmed };
  }
  if (isAntigravityUsageUnsupported(trimmed)) {
    return { ok: false, reason: "unsupported", detail: trimmed };
  }
  const rows = parseUsageRows(output);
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
