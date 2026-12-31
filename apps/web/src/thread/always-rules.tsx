import { cn } from "@/lib/utils";

import { ALLOW_ONCE, alwaysAllowLabel, alwaysRuleLines, type AlwaysRule } from "./request-model";

/** What "Always allow" would save, rule by rule, before anything is saved. */
export function AlwaysRules({
  rules,
  compact,
  once = ALLOW_ONCE,
}: {
  rules: readonly AlwaysRule[];
  compact: boolean;
  /** The answer that saves nothing, as its button says it. */
  once?: string;
}) {
  const save = alwaysAllowLabel(rules.length);
  return (
    <div
      data-testid="approval-always-rules"
      role="group"
      aria-label="What Always allow saves"
      className={cn(
        "mt-3 flex flex-col gap-2 rounded-(--radius-sm) border border-border bg-muted/30 p-2.5",
        compact ? "text-meta" : "text-reading",
      )}
    >
      <p className="font-medium">{save}?</p>
      <ul className="flex flex-col gap-2">
        {rules.map((rule, index) => {
          const lines = alwaysRuleLines(rule);
          return (
            <li
              key={`${rule.rule}:${index}`}
              data-testid="approval-always-rule"
              data-reach={rule.reach}
            >
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-meta">
                <dt className="text-muted-foreground">Rule</dt>
                <dd data-testid="approval-always-rule-text">
                  <code className="font-mono break-all">{lines.rule}</code>
                </dd>
                <dt className="text-muted-foreground">Applies to</dt>
                <dd data-testid="approval-always-applies">{lines.appliesTo}</dd>
                {lines.savedIn !== undefined && (
                  <>
                    <dt className="text-muted-foreground">Saved in</dt>
                    <dd data-testid="approval-always-saved" className="break-all">
                      {lines.savedIn}
                    </dd>
                  </>
                )}
              </dl>
            </li>
          );
        })}
      </ul>
      <p className="text-meta text-muted-foreground">
        Nothing is saved until you choose {save}. {once} saves nothing.
      </p>
    </div>
  );
}
