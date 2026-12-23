import { useRef, useState } from "react";

import { useLayoutSync, useSubscription } from "@/lib/effects";
import { useDelayed } from "@/lib/timers";
import { MachineMarker, type useThreadHost } from "@/thread/machine-marker";
import { alwaysRuleLines, type AlwaysRule } from "@/thread/request-model";

import { ARM_MS } from "./companion-dock-model";

function readableRequest(body: HTMLElement | null) {
  if (
    body === null ||
    body.clientHeight === 0 ||
    body.scrollHeight > body.clientHeight ||
    body.scrollWidth > body.clientWidth ||
    body.querySelector("[data-clamped]") !== null
  )
    return false;
  const panel = body.closest(".companion-panel")?.getBoundingClientRect();
  const box = body.getBoundingClientRect();
  return (
    panel !== undefined &&
    box.top >= Math.max(0, panel.top) &&
    box.bottom <= Math.min(innerHeight, panel.bottom) &&
    box.left >= Math.max(0, panel.left) &&
    box.right <= Math.min(innerWidth, panel.right)
  );
}

export function useRequestVisibility() {
  const body = useRef<HTMLDivElement>(null);
  const [readable, setReadable] = useState(false);
  useSubscription(() => {
    const element = body.current;
    if (element === null) return undefined;
    const check = () => setReadable(readableRequest(element));
    const sizes = new ResizeObserver(check);
    const observe = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const child of element.children) sizes.observe(child);
      check();
    };
    const changed = new MutationObserver(observe);
    changed.observe(element, {
      childList: true,
      attributes: true,
      attributeFilter: ["data-clamped"],
      subtree: true,
    });
    const visible = new IntersectionObserver(check, { threshold: 1 });
    visible.observe(element);
    observe();
    return () => {
      sizes.disconnect();
      changed.disconnect();
      visible.disconnect();
    };
  }, []);
  const reviewReady = useDelayed(readable, ARM_MS);
  const reviewed = () => {
    const element = body.current;
    if (
      !reviewReady ||
      element === null ||
      !readableRequest(element) ||
      !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    )
      return false;
    const panel = element.closest(".companion-panel");
    const box = element.getBoundingClientRect();
    for (const cover of panel?.querySelectorAll(".companion-peek, .companion-tools[data-open]") ??
      []) {
      const rect = cover.getBoundingClientRect();
      if (
        rect.bottom > box.top &&
        rect.top < box.bottom &&
        rect.left < box.right &&
        rect.right > box.left
      )
        return false;
    }
    return true;
  };

  return { body, readable, reviewReady, reviewed };
}

export function RuleReview({ rules }: { rules: readonly AlwaysRule[] }) {
  const ruleBox = useRef<HTMLDivElement>(null);
  useLayoutSync(() => {
    if (ruleBox.current?.closest(".companion-request")?.contains(document.activeElement) === true)
      ruleBox.current?.focus({ preventScroll: true });
    ruleBox.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, []);

  return (
    <div
      ref={ruleBox}
      tabIndex={-1}
      data-testid="companion-dock-rule"
      role="group"
      aria-label="What Always allow saves"
      className="flex shrink-0 flex-col gap-1 rounded-lg border border-edge px-2 py-1.5 text-meta outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {rules.map((rule, index) => {
        const lines = alwaysRuleLines(rule);
        return (
          <dl
            key={`${rule.rule}:${index}`}
            className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5"
          >
            <dt className="text-muted-foreground">Rule</dt>
            <dd>
              <code className="font-mono break-all">{lines.rule}</code>
            </dd>
            <dt className="text-muted-foreground">Applies to</dt>
            <dd>{lines.appliesTo}</dd>
            {lines.savedIn !== undefined && (
              <>
                <dt className="text-muted-foreground">Saved in</dt>
                <dd className="break-all">{lines.savedIn}</dd>
              </>
            )}
          </dl>
        );
      })}
    </div>
  );
}

export function ApprovalFacts({
  extras,
  checkouts,
  count,
  who,
  blockedPath,
  reason,
  host,
}: {
  extras: readonly { readonly label: string; readonly value: string }[];
  checkouts: readonly string[];
  count: number;
  who: readonly string[];
  blockedPath: string | undefined;
  reason: string | undefined;
  host: ReturnType<typeof useThreadHost>;
}) {
  const places = [...new Set(checkouts)];
  const names = [...new Set(who)];
  const parts = [
    ...(count > 1 ? [`${count} requests from ${names.join(", ")}`] : []),
    ...(places.length === 1 ? [`in ${places[0]}`] : []),
    ...extras.map((field) => `${field.label.toLowerCase()} ${field.value}`),
  ];
  if (parts.length === 0 && host === undefined && blockedPath === undefined && reason === undefined)
    return null;
  return (
    <div data-testid="companion-dock-facts" className="flex flex-col gap-0.5 text-meta text-subtle">
      {(parts.length > 0 || host !== undefined) && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 [overflow-wrap:anywhere]">
          {parts.length > 0 && <span className="min-w-0">{parts.join(" · ")}</span>}
          {host !== undefined && <MachineMarker hostId={host} />}
        </span>
      )}
      {blockedPath !== undefined && (
        <span className="font-mono text-destructive [overflow-wrap:anywhere]">
          Outside the workspace: {blockedPath}
        </span>
      )}
      {reason !== undefined && <span>{reason}</span>}
    </div>
  );
}
