import { Button } from "@/components/ui/button";

import type { ChatFollow } from "./companion-scroll";

/** Over the foot of the chat while something newer waits below: the way down to it. */
export function Newest({ follow }: { follow: ChatFollow }) {
  if (!follow.fresh) return null;
  return (
    <div className="relative h-0 shrink-0">
      <Button
        type="button"
        size="xs"
        variant="secondary"
        data-testid="companion-newest"
        className="absolute bottom-1 left-1/2 -translate-x-1/2 shadow-raised"
        onClick={follow.toNewest}
      >
        Jump to latest
      </Button>
    </div>
  );
}
