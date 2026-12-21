import { ThreadId } from "@gram/contracts";
import { expect, it } from "vitest";

import { createComputerViewMock } from "./mock";

const collect = async <T>(feed: AsyncIterable<T>) => {
  const events: T[] = [];
  for await (const event of feed) events.push(event);
  return events;
};

it("keeps pictures out of status subscriptions, and sends a picture per screen as the server does", async () => {
  const api = createComputerViewMock();
  const first = ThreadId.make("first");
  const second = ThreadId.make("second");
  api.simulateComputerScreen({ threadId: first });
  const abort = new AbortController();
  const status = collect(api.computerViewFeed(abort.signal, false));
  const pictures = collect(api.computerViewFeed(abort.signal));
  api.simulateComputerScreen({ threadId: first, action: "Typing" });
  api.simulateComputerScreen({ threadId: second });
  await api.computerViewStop(first);
  await api.computerViewStop(second);
  abort.abort();
  expect(await status).toMatchObject([
    { screen: { threadId: first } },
    { screen: { action: { summary: "Typing" } } },
    { screen: { threadId: second } },
    { screen: null },
  ]);
  expect((await pictures).map((event) => event.type)).toEqual([
    "screen",
    "frame",
    "screen",
    "screen",
    "frame",
    "screen",
  ]);
});
