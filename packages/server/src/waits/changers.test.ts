import type { ThreadId, WaitId } from "@gram/contracts";
import { describe, expect, it } from "vitest";
import { makeWaitChangers } from "./changers.ts";

const thread = "t-1" as ThreadId;
const item = { id: "w-1" as WaitId, source: "agent" } as const;

describe("who changed a Waiting on you item", () => {
  it("knows everyone since it was added", () => {
    const changers = makeWaitChangers();
    changers.added(thread, item.id, []);
    expect([...changers.of(thread, item)]).toEqual([]);
    changers.changed(thread, item.id, "ada");
    expect([...changers.of(thread, item)]).toEqual(["ada"]);
  });

  it("takes one it didn't see added as partly somebody unknown's, whoever changes it next", () => {
    const changers = makeWaitChangers();
    expect([...changers.of(thread, item)]).toEqual([undefined]);
    changers.changed(thread, item.id, "ada");
    expect([...changers.of(thread, item)]).toEqual([undefined, "ada"]);
  });
});
