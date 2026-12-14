import type { BudgetMeters, LimitUse } from "./orchestration.ts";

const LIMIT_AGENT: Readonly<Record<string, string>> = {
  claude: "Claude",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
};
const LIMIT_WINDOW: Readonly<Record<LimitUse["window"], string>> = {
  fiveHour: "5-hour",
  weekly: "weekly",
  monthly: "monthly",
};

export const utcMinute = (at: number): string => `${new Date(at).toISOString().slice(0, 16)}Z`;

const creditBalanceText = (balance: string): string =>
  balance.replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ","));

const limitAgentLabel = (limit: Pick<LimitUse, "agent" | "quota">): string =>
  limit.agent === "antigravity" && limit.quota === "gemini"
    ? "Antigravity Gemini"
    : limit.agent === "antigravity" && limit.quota === "3p"
      ? "Antigravity Claude and GPT"
      : (LIMIT_AGENT[limit.agent] ?? limit.agent);

const limitText = (limit: LimitUse): string =>
  `${limitAgentLabel(limit)} ${LIMIT_WINDOW[limit.window]} ${limit.usedPct}%` +
  (limit.creditsUnlimited === true
    ? " (unlimited credits)"
    : limit.credits === true || limit.creditsAvailable === true
      ? ` (on credits${limit.creditsBalance === undefined ? "" : `, ${creditBalanceText(limit.creditsBalance)} left`})`
      : "") +
  (limit.resetsAt === undefined ? "" : ` (resets ${utcMinute(limit.resetsAt)})`);

/**
 * The budget as the text gives it. A digest after the first gives the limits only while one is at
 * the pause share or held: the model is picked by fit, not by what is left, so a share that moved
 * a few points is nothing to act on. `list_workers` has them all.
 */
export const budgetLines = (budget: BudgetMeters, full = true): ReadonlyArray<string> => {
  const pause = budget.pauseAtPct;
  const limits = (budget.limits ?? []).filter(
    (limit) => full || limit.hold !== undefined || (pause !== undefined && limit.usedPct >= pause),
  );
  const lines = [
    `Workers: ${budget.liveWorkers}/${budget.maxConcurrentWorkers} live` +
      (limits.length === 0 ? "" : ` · limits used: ${limits.map(limitText).join(", ")}`) +
      (pause === undefined ? "" : ` · new workers pause at ${pause}% of a limit`),
  ];
  if (pause === undefined) return lines;
  for (const limit of limits) {
    if (limit.usedPct < pause && limit.hold === undefined) continue;
    const agent = limitAgentLabel(limit);
    const name = `${agent}'s ${LIMIT_WINDOW[limit.window]} limit`;
    const until = limit.resetsAt === undefined ? "it resets" : utcMinute(limit.resetsAt);
    lines.push(
      limit.hold === "paused"
        ? `New ${agent} workers are paused until ${until}, as the user chose at ${pause}% of ${name}: spawn_worker refuses them, running workers carry on, and a digest follows the reset.`
        : limit.hold === "keepGoing"
          ? `The user chose to keep spawning past ${pause}% of ${name} until ${until}.`
          : `${name} is at ${limit.usedPct}%: the next spawn_worker on it asks the user whether to pause new workers until ${until}.`,
    );
  }
  return lines;
};
