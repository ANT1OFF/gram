import { Clock3, SquareTerminal } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";

import { formatKeys } from "@/keyboard/registry";

import { deviceAskPlaces, type PlaceState } from "./device-ask-places";

const FIRST_HEIGHT = 190;
const NOT_KNOWN: PlaceState = { here: undefined, height: undefined, waits: false };

export interface DeviceAskPlaceProps {
  /** The request, by the id the computer knows it by. */
  readonly requestId: string;
  /** "Mac" or "computer". */
  readonly machine: string;
  /** Drawn where this page isn't in the app of the computer that asks. */
  readonly elsewhere: ReactNode;
  /** Drawn under the place, where this page is in that app. */
  readonly below?: ReactNode;
  /** On the place itself, for what looks for it. */
  readonly attributes?: Readonly<Record<`data-${string}`, string>>;
}

/**
 * The empty place of something this computer asks its person: the computer's app draws the ask over
 * it (`HostedSiteBridge.asks`), and the page learns only how tall to make it.
 */
export function DeviceAskPlace({
  requestId,
  machine,
  elsewhere,
  below,
  attributes,
}: DeviceAskPlaceProps) {
  const site = window.gramHostedSite?.asks;
  const [state, setState] = useState(NOT_KNOWN);
  const keep = useCallback(
    (element: HTMLElement | null) =>
      element === null || site === undefined
        ? undefined
        : deviceAskPlaces(site).keep(requestId, element, setState),
    [site, requestId],
  );
  if (site === undefined || state.here === false) return elsewhere;
  const asking = `This ${machine} is asking`;
  const place = (
    <section
      ref={keep}
      data-device-ask="here"
      {...attributes}
      aria-label={asking}
      style={state.waits ? undefined : { height: state.height ?? FIRST_HEIGHT }}
      className="flex max-h-[calc(var(--pane-height,100vh)*0.6)] flex-col justify-center rounded-(--radius-lg) text-meta text-muted-foreground"
    >
      {state.waits ? (
        <p className="flex items-center gap-2 py-1">
          <Clock3 aria-hidden className="size-icon-row shrink-0" />
          <span className="font-medium text-foreground">{asking} one more thing</span>
          Waits for the one above
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-2 px-3">
          <SquareTerminal aria-hidden className="size-icon-row shrink-0" />
          <span className="font-medium text-foreground">{asking}</span>
          <span>Press {formatKeys(site.keys)} to go to it.</span>
        </p>
      )}
    </section>
  );
  return below === undefined ? (
    place
  ) : (
    <div className="flex min-w-0 flex-col gap-3">
      {place}
      {below}
    </div>
  );
}
