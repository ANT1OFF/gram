import { CompanionFigure } from "./companion-figure";
import { signalsOfPose } from "./companion-model";
import { skinStyle } from "./companion-skin";
import { allSkins, useCompanionSkins } from "./skin-store";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The skins to pick from: the set Gram ships, an embedder's, and the person's own. `compact` is
 * the icon-only grid for the small Customize popover; otherwise each tile carries its name. The
 * grid scrolls once the set no longer fits, so a large shipped set stays reachable.
 */
export function SkinPicker({
  value,
  onChange,
  compact = false,
}: {
  value: string;
  onChange: (id: string) => void;
  compact?: boolean;
}) {
  const own = useCompanionSkins((s) => s.own);
  const hosted = useCompanionSkins((s) => s.hosted);
  const remove = useCompanionSkins((s) => s.remove);
  const skins = allSkins({ own, hosted });
  return (
    <div
      role="radiogroup"
      aria-label="Skin"
      data-testid="companion-skins"
      className={cn(
        "grid gap-2 overflow-y-auto overscroll-contain pr-0.5",
        compact ? "grid-cols-5 max-h-48" : "grid-cols-4 max-h-80 phone:grid-cols-3",
      )}
    >
      {skins.map((skin) => {
        const mine = own.some((s) => s.id === skin.id);
        return (
          <div key={skin.id} className="relative">
            <button
              type="button"
              role="radio"
              aria-checked={skin.id === value}
              aria-label={skin.name}
              title={skin.name}
              data-testid={`companion-skin-${skin.id}`}
              onClick={() => onChange(skin.id)}
              className={cn(
                "flex w-full min-w-0 flex-col items-center gap-1.5 rounded-lg border text-meta outline-none focus-visible:focus-ring",
                compact ? "p-1" : "px-2 py-3",
                skin.id === value
                  ? "border-primary bg-surface-2 text-foreground"
                  : "border-edge text-muted-foreground hover:bg-surface-2",
              )}
            >
              <span aria-hidden style={skinStyle(skin)} className="grid place-items-center">
                <CompanionFigure
                  skin={skin}
                  signals={signalsOfPose("idle")}
                  size={compact ? 28 : 40}
                />
              </span>
              {!compact && <span className="w-full truncate text-center">{skin.name}</span>}
            </button>
            {mine && !compact && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="absolute -top-2 -right-2 h-6 px-2"
                aria-label={`Remove ${skin.name}`}
                data-testid={`companion-skin-remove-${skin.id}`}
                onClick={() => remove(skin.id)}
              >
                ×
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
