import type { HostedDeviceView } from "@gram/contracts";
import { useCallback, useState } from "react";

import { useSubscription } from "@/lib/effects";

export type HostedDeviceBridge = NonNullable<NonNullable<Window["gram"]>["hostedDevice"]>;

/** The desktop app's hosted-server bridge, where this page has one. */
export const hostedDeviceBridge = (): HostedDeviceBridge | undefined =>
  typeof window === "undefined" ? undefined : window.gram?.hostedDevice;

/**
 * The hosted servers this computer is signed in to, as the desktop app's main process tells it:
 * read once and again on each change it announces. `undefined` while the first read is under way,
 * `null` where there is no device (hosted features off, or a read that failed).
 */
export const useHostedDevice = (bridge: HostedDeviceBridge | undefined) => {
  const [state, setState] = useState<HostedDeviceView | null>();
  const read = useCallback(() => {
    if (bridge === undefined) return;
    void bridge.state().then(setState, () => setState(null));
  }, [bridge]);
  useSubscription(() => {
    if (bridge === undefined) return undefined;
    read();
    return bridge.onChange(read);
  }, [bridge, read]);
  return { state, read };
};
