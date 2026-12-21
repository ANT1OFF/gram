import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useMountEffect } from "@/lib/effects";
import type { LazyPart } from "@/lib/lazy-part";

/**
 * Draws a part of the app whose code loads apart, at once when the code is here. While it loads
 * the frame is empty; if it fails to load, only this place says so and offers to try again, and
 * the rest of the app carries on. (A `React.lazy` that fails replaces the whole app.)
 */
export function LoadedPart<T extends object>({
  part,
  unloaded,
  testId,
  frame = (content) => content,
  children,
}: {
  part: Pick<LazyPart<T>, "preload" | "current">;
  /** What to say when the code didn't load. */
  unloaded: string;
  testId: string;
  /** What goes around the part's place until the part is drawn; its content is null while loading. */
  frame?: (content: ReactNode) => ReactNode;
  children: (module: T) => ReactNode;
}) {
  const [loaded, setLoaded] = useState(() => part.current());
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    part.preload().then(
      (module) => setLoaded(() => module),
      () => setFailed(true),
    );
  };
  useMountEffect(() => {
    if (loaded === undefined) load();
  });
  if (loaded !== undefined) return children(loaded);
  if (!failed) return frame(null);
  return frame(
    <div
      role="status"
      data-testid={testId}
      className="flex flex-col items-center gap-2 p-6 text-center text-reading text-muted-foreground"
    >
      <p>{unloaded}</p>
      <Button size="sm" variant="outline" onClick={load}>
        Try again
      </Button>
    </div>,
  );
}
