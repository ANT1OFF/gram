import {
  isAntigravityGeminiModel,
  limitCurrent,
  LIMIT_NO_RESET_TTL_MS,
  rosterName,
  type LimitRecord,
  type LimitUse,
  type ModelRef,
  type RosterModel,
} from "@gram/contracts";
import { holdOf, limitAgentName, limitUses, usedPct } from "./limit-pause.ts";
import type { LimitHold } from "./outbox.ts";

export type UsageWindow = Omit<LimitUse, "usedPct"> & {
  readonly usedPct?: number;
  readonly lastUsedPct?: number;
  readonly ageHours?: number;
  readonly freshness: "current" | "stale" | "unknown";
  readonly readAt?: number;
  readonly models: "agent" | "unknown" | readonly string[];
};

const matches = (agent: string, quota: string | undefined, model: ModelRef) => {
  if (model.profileId !== undefined || model.agent !== agent) return false;
  if (agent === "copilot" && quota === "premium_interactions") return false;
  if (agent === "antigravity")
    return quota === "gemini"
      ? isAntigravityGeminiModel(model.model)
      : quota === "3p" && /^(claude|gpt)(-|$)/i.test(model.model);
  if (agent === "claude" && quota !== undefined)
    return model.model.toLowerCase().split("-").includes(quota);
  return true;
};

interface WindowSpec {
  readonly window: LimitUse["window"];
  readonly quota?: string;
}

const expectedWindows = (
  agent: string,
  readings: readonly LimitRecord[],
): readonly WindowSpec[] => {
  const both = [{ window: "weekly" }, { window: "fiveHour" }] as const;
  const reported = (quota: string) => readings.some((r) => r.quota === quota);
  switch (agent) {
    case "grok":
      return [{ window: "weekly" }];
    case "copilot":
      return reported("premium_interactions")
        ? [{ window: "monthly" }, { window: "monthly", quota: "premium_interactions" }]
        : [{ window: "monthly" }];
    case "antigravity":
      return ["gemini", "3p"].flatMap((quota) => both.map((w) => ({ ...w, quota })));
    case "claude":
      return [
        ...both,
        ...["opus", "sonnet"]
          .filter(reported)
          .map((quota) => ({ window: "weekly" as const, quota })),
      ];
    case "codex":
      return both;
    default:
      return [];
  }
};

/** Keep incomplete readings separate from the numeric ledger used for pause decisions. */
export function usageWindows(
  records: readonly LimitRecord[],
  agents: ReadonlySet<string>,
  now: number,
  roster: readonly RosterModel[] = [],
  holds?: readonly LimitHold[],
): UsageWindow[] {
  const result: UsageWindow[] = [];
  for (const agent of agents) {
    const readings = records.filter((r) => r.agent === agent && r.profileId === undefined);
    for (const spec of expectedWindows(agent, readings)) {
      const { window, quota } = spec;
      const models =
        quota === undefined
          ? "agent"
          : quota === "premium_interactions"
            ? "unknown"
            : roster.filter((m) => matches(agent, quota, m)).map(rosterName);
      const raw =
        window === "weekly" ? "seven_day" : window === "fiveHour" ? "five_hour" : "monthly";
      const record = readings.find(
        (r) =>
          r.window === raw &&
          (agent === "copilot" && !quota ? r.scope !== "models" : r.quota === quota),
      );
      const base = { agent, ...spec, models } as const;
      if (!record || !limitCurrent(record, now)) {
        result.push({ ...base, freshness: "unknown" });
      } else if (now - record.at >= LIMIT_NO_RESET_TTL_MS) {
        const hold = holdOf(holds, record, now);
        result.push({
          ...base,
          freshness: "stale",
          lastUsedPct: usedPct(record.utilization),
          ageHours: Math.floor((now - record.at) / 3600000),
          readAt: record.at,
          ...(hold === undefined ? {} : { hold: hold.decision }),
          ...(record.resetsAt === undefined ? {} : { resetsAt: record.resetsAt }),
        });
      } else {
        result.push({
          ...base,
          ...limitUses([record], holds, now)[0],
          freshness: "current",
          readAt: record.at,
        });
      }
    }
  }
  return result;
}

const label = (w: UsageWindow) =>
  w.quota === "3p" ? "Antigravity Claude/GPT" : limitAgentName(w.agent, w.quota);
const name = (w: UsageWindow) =>
  (w.quota === "premium_interactions"
    ? "premium "
    : w.agent === "claude" && w.quota
      ? w.quota + " "
      : "") + (w.window === "fiveHour" ? "5h" : w.window);
const share = (w: UsageWindow) =>
  w.freshness === "stale"
    ? `${w.lastUsedPct}% (${w.ageHours}h ago) stale`
    : w.usedPct === undefined
      ? "unknown"
      : w.usedPct + "%";

export function usageNotes(windows: readonly UsageWindow[]): string[] {
  const groups = Map.groupBy(windows, label);
  const score = (group: UsageWindow[]) => Math.max(...group.map((w) => w.usedPct ?? 101));
  const partsByPool = [...groups]
    .toSorted((a, b) => score(a[1]) - score(b[1]))
    .map(([pool, group]) => {
      const credits = group.find(
        (w) =>
          w.creditsUnlimited || w.creditsBalance !== undefined || w.creditsAvailable || w.credits,
      );
      const parts = group.map((w) => share(w) + " " + name(w));
      if (credits)
        parts.push(
          credits.creditsUnlimited
            ? "unlimited credits"
            : credits.creditsBalance !== undefined && /^\d+(?:\.\d+)?$/.test(credits.creditsBalance)
              ? "credits " + credits.creditsBalance + " left"
              : "credits available",
        );
      return pool + " " + parts.join(", ");
    });
  return partsByPool.length === 0 ? [] : ["Usage: " + partsByPool.join(" · ")];
}

export function spawnUsageWarning(
  records: readonly LimitRecord[],
  model: ModelRef,
  now: number,
  pauseAtPct = 85,
): string | undefined {
  if (model.profileId !== undefined) return undefined;
  const warnings = usageWindows(records, new Set([model.agent]), now).filter(
    (w) =>
      matches(w.agent, w.quota, model) &&
      (w.usedPct === undefined || w.usedPct >= Math.min(85, pauseAtPct)),
  );
  if (!warnings.length) return undefined;
  const details = warnings.map((w) => {
    const reset = w.resetsAt === undefined ? "unknown" : new Date(w.resetsAt).toISOString();
    return `${label(w)} ${name(w)} ${share(w)} (reset ${reset})`;
  });
  return `Usage: ${details.join(", ")}`;
}
