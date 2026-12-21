// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setServerBase } from "@/api/server-base";
import { useThreadsStore } from "@/stores/threads";

import {
  draftKey,
  draftOf,
  failSend,
  restoreFailed,
  threadLife,
  useCompanionDrafts,
} from "./companion-drafts";

const one = "t-one" as ThreadId;
const two = "t-two" as ThreadId;

/** This window's list of threads: each id made at the given time. */
const threads = (made: Readonly<Record<string, number>>) =>
  useThreadsStore.setState({
    ready: true,
    byId: Object.fromEntries(
      Object.entries(made).map(([id, createdAt]) => [id, { thread: { id, createdAt } }]),
    ) as never,
  });

describe("companion drafts", () => {
  beforeEach(() => {
    useThreadsStore.setState({ ready: false, byId: {} });
    useCompanionDrafts.setState({ drafts: {} });
  });
  afterEach(() => setServerBase(undefined));

  it("keeps each thread's words apart, and an emptied draft is forgotten", () => {
    const { put } = useCompanionDrafts.getState();
    put(draftKey(one), { text: "and check the phone lay", caret: { start: 23, end: 23 } });
    put(draftKey(two), { text: "other thread" });
    expect(draftOf(draftKey(one))).toMatchObject({
      text: "and check the phone lay",
      caret: { start: 23, end: 23 },
    });
    expect(draftOf(draftKey(two)).text).toBe("other thread");
    put(draftKey(two), { text: "" });
    expect(useCompanionDrafts.getState().drafts[draftKey(two)]).toBeUndefined();
  });

  it("never shows one account's draft under another's server, nor keeps it", () => {
    setServerBase("/cells/acme/");
    useCompanionDrafts.getState().put(draftKey(one), { text: "acme words" });
    setServerBase("/cells/other/");
    expect(draftOf(draftKey(one)).text).toBe("");
    useCompanionDrafts.getState().put(draftKey(two), { text: "other words" });
    expect(JSON.stringify(useCompanionDrafts.getState().drafts)).not.toContain("acme words");
    // A late write for the server before goes nowhere.
    useCompanionDrafts.getState().put(draftKey(one, "/cells/acme/"), { text: "late" });
    failSend(draftKey(one, "/cells/acme/"), "late send", "offline", undefined);
    expect(JSON.stringify(useCompanionDrafts.getState().drafts)).not.toMatch(/late/);
  });

  it("puts a failed send back into an empty box, with why", () => {
    failSend(draftKey(one), "ship it", "the socket closed", undefined);
    expect(draftOf(draftKey(one))).toMatchObject({
      text: "ship it",
      note: "Not sent: the socket closed",
      failed: undefined,
    });
  });

  it("keeps a failed send apart from words typed since, until it is put back", () => {
    const key = draftKey(one);
    useCompanionDrafts.getState().put(key, { text: "newer words" });
    failSend(key, "older words", "the server refused it", undefined);
    expect(draftOf(key)).toMatchObject({ text: "newer words", failed: "older words" });
    restoreFailed(key);
    expect(draftOf(key)).toMatchObject({
      text: "newer words\nolder words",
      failed: undefined,
      note: undefined,
    });
  });

  it("loses no words when sends fail one after another while the person keeps typing", () => {
    const key = draftKey(one);
    const { put } = useCompanionDrafts.getState();
    // A is sent, then B typed; A fails.
    put(key, { text: "B" });
    failSend(key, "A", "offline", undefined);
    // B is sent (the box empties) and fails too, with A still waiting.
    put(key, { text: "" });
    failSend(key, "B", "offline", undefined);
    expect(draftOf(key)).toMatchObject({ text: "", failed: "A\nB" });
    // C is typed, and a third send in flight fails.
    put(key, { text: "C" });
    failSend(key, "D", "offline", undefined);
    expect(draftOf(key)).toMatchObject({ text: "C", failed: "A\nB\nD" });
    restoreFailed(key);
    expect(draftOf(key)).toMatchObject({ text: "C\nA\nB\nD", failed: undefined });
  });

  it("keeps no empty words when a send with only a picture fails", () => {
    const key = draftKey(one);
    useCompanionDrafts.getState().put(key, { text: "follow-up" });
    failSend(key, "", "offline", undefined);
    expect(draftOf(key)).toMatchObject({ text: "follow-up", note: "Not sent: offline" });
    expect(draftOf(key).failed).toBeUndefined();
  });

  it("files a late failure under the thread it was sent to, not the one shown now", () => {
    const sentTo = draftKey(one);
    useCompanionDrafts.getState().put(draftKey(two), { text: "typing elsewhere" });
    failSend(sentTo, "for thread one", "offline", undefined);
    expect(draftOf(sentTo).text).toBe("for thread one");
    expect(draftOf(draftKey(two))).toMatchObject({ text: "typing elsewhere" });
  });

  it("keeps a draft through a new list of threads that still has its thread", () => {
    threads({ [one]: 100 });
    useCompanionDrafts.getState().put(draftKey(one), { text: "half a thought" });
    threads({ [one]: 100, [two]: 200 });
    expect(draftOf(draftKey(one)).text).toBe("half a thought");
  });

  it("drops a draft once its thread is gone, or made again under its id", () => {
    threads({ [one]: 100, [two]: 200 });
    useCompanionDrafts.getState().put(draftKey(one), { text: "for the old one" });
    useCompanionDrafts.getState().put(draftKey(two), { text: "for two" });
    threads({ [one]: 300, [two]: 200 });
    expect(draftOf(draftKey(one)).text).toBe("");
    threads({ [one]: 300 });
    expect(draftOf(draftKey(two)).text).toBe("");
  });

  it("drops a late failure for a thread made again, or gone, since it was sent", () => {
    threads({ [one]: 100 });
    const life = threadLife(one);
    threads({ [one]: 300 });
    failSend(draftKey(one), "for the old one", "offline", life);
    expect(draftOf(draftKey(one)).text).toBe("");
    threads({});
    failSend(draftKey(one), "for a gone one", "offline", 300);
    expect(useCompanionDrafts.getState().drafts).toEqual({});
  });

  it("shows nothing of one sign-in to the next at the same address, late failures included", () => {
    threads({ [one]: 100 });
    useCompanionDrafts.getState().put(draftKey(one), { text: "first person's words" });
    const life = threadLife(one);
    // The session is renewed as someone else: their own threads arrive.
    threads({ [two]: 500 });
    failSend(draftKey(one), "first person's send", "offline", life);
    expect(JSON.stringify(useCompanionDrafts.getState().drafts)).not.toContain("first person");
  });

  it("is never written to storage", () => {
    useCompanionDrafts.getState().put(draftKey(one), { text: "private words" });
    failSend(draftKey(one), "private send", "offline", undefined);
    expect(JSON.stringify({ ...localStorage })).not.toContain("private");
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("private");
  });
});
