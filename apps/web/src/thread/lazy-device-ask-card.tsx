import type { ApprovalRequest, ThreadId } from "@gram/contracts";

import { useWaitsOnAnother } from "@/embed/store";
import { lazyPart } from "@/lib/lazy-part";

/** The device ask card's code: `device-ask-card.tsx`, apart from what every thread loads. */
export const deviceAskCards = lazyPart(() => import("./device-ask-card"));

/** `DeviceAskCard`, and where to answer in words alone until its code is there, or if it never is. */
export function LazyDeviceAskCard(props: {
  threadId: ThreadId;
  request: ApprovalRequest;
  onDevice: NonNullable<ApprovalRequest["onDevice"]>;
  small: boolean;
}) {
  const Card = deviceAskCards.useModule(true)?.default;
  const anothers = useWaitsOnAnother(props.onDevice.person);
  if (Card !== undefined) return <Card {...props} />;
  const { machine } = props.onDevice;
  return (
    <p data-testid="device-ask-unloaded" className="text-meta text-muted-foreground">
      {anothers
        ? `Another person's ${machine} is asking.`
        : `Your ${machine} is asking. Answer it there.`}
    </p>
  );
}
