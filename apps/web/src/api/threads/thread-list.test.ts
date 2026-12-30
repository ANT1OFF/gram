import type { ServerEvent, ThreadsPart, ThreadSummary } from "@gram/contracts";
import * as Stream from "effect/Stream";
import { NotImplemented, ThreadId } from "@gram/contracts";
import { expect, it } from "vitest";

import { createConnectionMonitor } from "../connection";
import type { RpcContext } from "../rpc-client";
import { threadsRpc } from "./rpc";

const summary = (id: string) => ({ thread: { id } }) as unknown as ThreadSummary;
const part = (...ids: string[]): ThreadsPart => ({
  type: "threads.part",
  threads: ids.map(summary),
});
const marked = (...ids: string[]): ThreadsPart => ({
  ...part(...ids),
  marks: ids.map((id) => `mark-${id}`),
});
const named = (ids: string[], ...sent: string[]): ThreadsPart => ({
  ...marked(...sent),
  ids: ids.map((id) => ThreadId.make(id)),
});
const last = (...ids: string[]): ServerEvent => ({
  type: "threads.snapshot",
  threads: ids.map(summary),
});
const removed = { type: "thread.removed", threadId: "a" } as unknown as ServerEvent;

const eventsOf = async (
  inParts: Array<Stream.Stream<ServerEvent | ThreadsPart, unknown>>,
  whole: Stream.Stream<ServerEvent> = Stream.empty,
  most = 2,
) => {
  const connection = createConnectionMonitor();
  const client = {
    "events.subscribeInParts": (payload?: { held?: Record<string, string> }) => {
      asked.push(payload?.held);
      return inParts.shift() ?? Stream.never;
    },
    "events.subscribe": () => whole,
  } as unknown as RpcContext["client"];
  const abort = new AbortController();
  const seen: ServerEvent[] = [];
  const waiting: boolean[] = [];
  const asked: unknown[] = [];
  for await (const event of threadsRpc({ client, connection }).events(abort.signal)) {
    seen.push(event);
    waiting.push(connection.awaitingLongFrame());
    if (seen.length >= most) abort.abort();
  }
  return { seen, waiting, asked };
};

it("shows a list that came in parts once it is whole, in its order, and what follows it", async () => {
  const { seen } = await eventsOf([
    Stream.fromIterable([part("a", "b"), part("c"), last("d"), removed]),
  ]);
  expect(seen).toEqual([last("a", "b", "c", "d"), removed]);
});

it("drops the parts of a list the connection was lost in, and takes the next one whole", async () => {
  const { seen } = await eventsOf(
    [
      Stream.concat(Stream.make(part("a", "b")), Stream.fail(new Error("dropped"))),
      Stream.fromIterable([part("a"), last("c")]),
    ],
    Stream.make(removed),
    1,
  );
  expect(seen).toEqual([last("a", "c")]);
});

it("goes on from the parts it has when the connection is lost, and shows only what is listed now", async () => {
  const { seen, asked } = await eventsOf([
    Stream.concat(Stream.make(marked("a", "b", "gone")), Stream.fail(new Error("dropped"))),
    Stream.concat(
      Stream.make(named(["b", "new", "a"], "new"), last("c")),
      Stream.fail(new Error("dropped")),
    ),
    Stream.fromIterable([named(["new", "b"]), last("c")]),
  ]);
  expect(seen).toEqual([last("b", "new", "a", "c"), last("new", "b", "c")]);
  expect(asked).toEqual([
    undefined,
    { a: "mark-a", b: "mark-b", gone: "mark-gone" },
    { a: "mark-a", b: "mark-b", new: "mark-new" },
  ]);
});

it("asks for the whole list again when it is told of a thread it doesn't hold", async () => {
  const { seen, asked } = await eventsOf(
    [
      Stream.concat(Stream.make(marked("a")), Stream.fail(new Error("dropped"))),
      Stream.fromIterable([named(["a", "unknown"]), last("c")]),
      Stream.fromIterable([marked("a", "unknown"), last("c")]),
    ],
    Stream.empty,
    1,
  );
  expect(seen).toEqual([last("a", "unknown", "c")]);
  expect(asked).toEqual([undefined, { a: "mark-a" }, undefined]);
});

it("asks an older server for the whole list, and waits for that one frame", async () => {
  let waited: boolean | undefined;
  const missing = Stream.fail(new NotImplemented({ rpc: "events.subscribeInParts" }));
  const connection = createConnectionMonitor();
  const client = {
    "events.subscribeInParts": () => missing,
    "events.subscribe": () =>
      Stream.suspend(() => {
        waited = connection.awaitingLongFrame();
        return Stream.fromIterable([last("a"), removed]);
      }),
  } as unknown as RpcContext["client"];
  const abort = new AbortController();
  const seen: unknown[] = [];
  for await (const event of threadsRpc({ client, connection }).events(abort.signal)) {
    seen.push(event);
    expect(connection.awaitingLongFrame()).toBe(false);
    if (seen.length === 2) abort.abort();
  }
  expect(waited).toBe(true);
  expect(seen).toEqual([last("a"), removed]);
});

it("tells of each lost connection, and of none that is closed on purpose", async () => {
  const client = {
    "events.subscribeInParts": () =>
      opened++ === 0
        ? Stream.concat(Stream.make(last("a")), Stream.fail(new Error("dropped")))
        : Stream.make(last("b")),
  } as unknown as RpcContext["client"];
  let opened = 0;
  const abort = new AbortController();
  const heard: string[] = [];
  const events = threadsRpc({ client, connection: createConnectionMonitor() }).events(
    abort.signal,
    () => heard.push("dropped"),
  );
  for await (const event of events) {
    if (event.type === "threads.snapshot") heard.push(event.threads[0]!.thread.id);
    if (heard.length === 3) abort.abort();
  }
  expect(heard).toEqual(["a", "dropped", "b"]);
});
