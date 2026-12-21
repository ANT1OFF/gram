import type { ComputerScreenState, ComputerViewEvent, ThreadId } from "@gram/contracts";

import { mockPageFrame } from "../browser-view/mock-frame";
import { createChannel } from "../channel";
import type { ComputerViewApi, ComputerViewFeedEvent } from "./types";

type Status = Extract<ComputerViewEvent, { type: "screen" }>["status"];

/** The private screen on the mock server, as `simulateComputerScreen` stages it. */
export interface MockComputerScreen {
  /** The thread using it; absent, no screen is up. */
  readonly threadId?: ThreadId | undefined;
  /** What was last done on it, in words. */
  readonly action?: string | undefined;
  /** Why there is no screen: it is starting, or couldn't start. */
  readonly status?: Status;
}

export interface ComputerViewMockControls {
  /** Dev and e2e hook: the private screen, sent to whoever watches it. */
  simulateComputerScreen(scene: MockComputerScreen): void;
  /** How many times `computerViewStop` was asked. */
  readonly computerScreenStops: { count: number };
}

const eventsOf = (scene: MockComputerScreen): ComputerViewFeedEvent[] => {
  const frame = mockPageFrame();
  const screen: ComputerScreenState | null =
    scene.threadId === undefined
      ? null
      : {
          width: frame.width,
          height: frame.height,
          threadId: scene.threadId,
          ...(scene.action === undefined ? {} : { action: { summary: scene.action, at: 0 } }),
        };
  return [
    { type: "screen", screen, ...(scene.status === undefined ? {} : { status: scene.status }) },
    ...(screen === null ? [] : [frame]),
  ];
};

/**
 * The mock server's private screen: none until one is staged, and Stop ends it. Like the server, a
 * watcher of pictures gets one as it starts watching, and then only a picture that differs from
 * the last it got; a screen for another thread, or none, starts that over.
 */
export const createComputerViewMock = (): ComputerViewApi & ComputerViewMockControls => {
  let scene: MockComputerScreen = {};
  const watchers = new Set<(events: ComputerViewFeedEvent[]) => void>();
  const lastSent = new Map<(events: ComputerViewFeedEvent[]) => void, string>();
  const computerScreenStops = { count: 0 };
  const stage = (next: MockComputerScreen) => {
    if (next.threadId !== scene.threadId) lastSent.clear();
    scene = next;
    const events = eventsOf(scene);
    for (const send of watchers) send(events);
  };
  return {
    computerViewFeed: (signal, frames = true) => {
      const send = (events: ComputerViewFeedEvent[]) => {
        for (const event of events) {
          if (event.type !== "frame") channel.push(event);
          else if (frames && lastSent.get(send) !== event.jpeg) {
            lastSent.set(send, event.jpeg);
            channel.push(event);
          }
        }
      };
      const channel = createChannel<ComputerViewFeedEvent>(signal, () => {
        watchers.delete(send);
        lastSent.delete(send);
      });
      if (!channel.closed) {
        watchers.add(send);
        send(eventsOf(scene));
      }
      return channel;
    },
    computerViewStop: async (threadId) => {
      if (scene.threadId !== threadId) return;
      computerScreenStops.count += 1;
      stage({});
    },
    simulateComputerScreen: stage,
    computerScreenStops,
  };
};
