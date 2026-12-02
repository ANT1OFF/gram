import { lazy, Suspense, type ComponentProps } from "react";

import type { StartFromField as Field, StartFromQuote as Quote } from "./start-from-field";

const LazyField = lazy(() =>
  import("./start-from-field").then((module) => ({ default: module.StartFromField })),
);
const LazyQuote = lazy(() =>
  import("./start-from-field").then((module) => ({ default: module.StartFromQuote })),
);

/**
 * New's Start from, loaded after the form so it stays out of the route's first load; until it
 * arrives, its label and an empty field of the same size hold its place.
 */
export function StartFromField(props: ComponentProps<typeof Field>) {
  return (
    <Suspense
      fallback={
        <div className="flex flex-col gap-2 pb-2" aria-hidden>
          <span className="text-meta font-medium text-muted-foreground">Start from</span>
          <span className="h-8 rounded-lg border border-input" />
        </div>
      }
    >
      <LazyField {...props} />
    </Suspense>
  );
}

/** The picked issue's quote in the draft, loaded with the field. */
export function StartFromQuote(props: ComponentProps<typeof Quote>) {
  if (props.pick?.kind !== "issue") return null;
  return (
    <Suspense fallback={null}>
      <LazyQuote {...props} />
    </Suspense>
  );
}
