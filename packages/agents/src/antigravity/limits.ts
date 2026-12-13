import type { SubscriptionLimitReport, SubscriptionLimitWindow } from "@gram/contracts";
import * as Predicate from "effect/Predicate";

const object = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? value : {};

const GEMINI_GROUP = /^gemini\b/i;
const GEMINI_BUCKET = /^gemini(?:-|$)/i;

const INHERITED_CONFIG_VARS: ReadonlySet<string> = new Set([
  "ANTIGRAVITY_CONFIG_REL_DIR",
  "ANTIGRAVITY_PERM_GRANTS",
  "ANTIGRAVITY_PLUGIN_SHIM_DIR",
]);

/** Environment for `agy usage --json`: strips inherited config overrides and disables auto-update. */
export const antigravityUsageEnv = (
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !INHERITED_CONFIG_VARS.has(key)) out[key] = value;
  }
  out["AGY_CLI_DISABLE_AUTO_UPDATE"] = "true";
  return out;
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
    utilization: normalized,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  };
};

/**
 * Parses `agy usage` tab-separated rows (`pool\twindow\tpercent%\tresetIso`).
 * Keeps only the Gemini Models pool's 5-hour and weekly windows; third-party pools
 * ("Claude and GPT models"), unknown pools/windows, and malformed rows are ignored.
 */
export function parseAntigravityUsageText(text: string): ReadonlyArray<SubscriptionLimitReport> {
  const seen = new Set<SubscriptionLimitWindow>();
  const reports: Array<SubscriptionLimitReport> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const cols = rawLine.split("\t");
    if (cols.length < 3) continue;
    const pool = cols[0]?.trim() ?? "";
    if (!GEMINI_GROUP.test(pool)) continue;
    const window = windowOf(cols[1]);
    if (window === undefined || seen.has(window)) continue;
    const percentMatch = /^(\d+(?:\.\d+)?)%$/.exec(cols[2]?.trim() ?? "");
    if (percentMatch === null) continue;
    const remaining = Number(percentMatch[1]);
    if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100) continue;
    const resetsAt = parseResetAt(cols[3]);
    seen.add(window);
    reports.push(reportOf(window, (100 - remaining) / 100, resetsAt));
  }
  return reports;
}

/**
 * Parses the structured JSON envelope from `agy usage --json`.
 * Uses `command.data.groups[].buckets[]` for full-precision `remaining_fraction`, preferring
 * Gemini pool buckets (`gemini-*` or group starting with "Gemini") and ignoring disabled or
 * third-party pools. Falls back to the tab-separated `response` string if `command.data.groups`
 * is absent. Rejects failed envelopes or responses that executed a model turn (`num_turns > 0`).
 */
export function parseAntigravityUsageJson(raw: unknown): ReadonlyArray<SubscriptionLimitReport> {
  const envelope = object(raw);
  if (envelope["status"] !== "SUCCESS") return [];
  const turns = envelope["num_turns"];
  if (typeof turns === "number" && turns > 0) return [];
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
        const isGemini = id !== "" ? GEMINI_BUCKET.test(id) : GEMINI_GROUP.test(groupName);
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
    return reports;
  }
  return typeof envelope["response"] === "string"
    ? parseAntigravityUsageText(envelope["response"])
    : [];
}

/**
 * Parses `agy usage` output, accepting either the `--json` envelope or tab-separated text rows.
 */
export function antigravitySubscriptionLimits(
  output: string,
): ReadonlyArray<SubscriptionLimitReport> {
  const trimmed = output.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("{")) {
    try {
      return parseAntigravityUsageJson(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }
  return parseAntigravityUsageText(output);
}

/** Whether `agy usage` failed because the CLI has no Google sign-in. */
export const isAntigravitySignedOut = (output: string): boolean =>
  /please sign in|not logged in|sign in to view account usage/i.test(output);

/** Whether `agy` is too old to support the `usage` subcommand (pre-1.5.22). */
export const isAntigravityUsageUnsupported = (output: string): boolean =>
  /unexpected argument\s+"?usage"?|unknown command\s+"?usage"?|flag provided but not defined/i.test(
    output,
  );
