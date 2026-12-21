// @vitest-environment happy-dom
import type { ThreadId, WorkspaceId } from "@gram/contracts";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NeedsYouItem } from "@/orchestration/needs-you-items";
import { useServerSettings } from "@/settings-sync/store";

import { avatarHint } from "./companion-avatar";
import {
  EMPTY_UNREAD,
  EMPTY_URGENT,
  markUnreadRead,
  noticeUrgent,
  stepUnread,
  unreadReplyKey,
  unreadTaskKey,
  urgentEventKey,
  useDrop,
  type ObservedThread,
} from "./companion-drops";
import type { CompanionTask } from "./companion-model";
import {
  avatarAccessibleLabel,
  EMPTY_SPEECH_TRACKER,
  stepSpokenReply,
  useSpokenReplies,
} from "./companion-pebble";
import { useCompanion } from "./companion-store";

const tid = (id: string) => id as ThreadId;
const wid = (id: string) => id as WorkspaceId;

const doneTask = (id: string, extra: Partial<CompanionTask> = {}): CompanionTask => ({
  id: tid(id),
  title: `Task ${id}`,
  phase: "done",
  line: `Finished ${id}`,
  at: 100,
  ...extra,
});

const failedTask = (id: string, extra: Partial<CompanionTask> = {}): CompanionTask => ({
  id: tid(id),
  title: `Task ${id}`,
  phase: "failed",
  line: `Failed ${id}`,
  at: 200,
  ...extra,
});

const askItem = (
  key: string,
  title: string,
  extra: Partial<Pick<NeedsYouItem, "threadId" | "workspace" | "workspaceId">> = {},
): NeedsYouItem =>
  ({
    key,
    kind: "question",
    title,
    ...extra,
  }) as unknown as NeedsYouItem;

describe("stepUnread", () => {
  it("keys unread replies by workspace, thread and event, and ignores initial baseline history", () => {
    const tA = tid("t-a");
    const tB = tid("t-b");
    const baseline = stepUnread(EMPTY_UNREAD, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m0", text: "Old alpha reply", settled: true },
        },
        {
          threadId: tB,
          loaded: true,
          workspaceId: "ws-b",
          workspace: "Beta",
          reply: { id: "m0", text: "Old beta reply", settled: true },
        },
      ],
      tasks: [doneTask("w0", { workspaceId: "ws-a", workspace: "Alpha", at: 10 })],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 1000,
    });
    expect(baseline.unread).toEqual([]);

    // Same message id ("m1") in two different workspaces produces two distinct unread keys.
    const arrived = stepUnread(baseline, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m1", text: "Alpha new reply", settled: true },
        },
        {
          threadId: tB,
          loaded: true,
          workspaceId: "ws-b",
          workspace: "Beta",
          reply: { id: "m1", text: "Beta new reply", settled: true },
        },
      ],
      tasks: [
        doneTask("w0", { workspaceId: "ws-a", workspace: "Alpha", at: 10 }),
        doneTask("w1", { workspaceId: "ws-b", workspace: "Beta", at: 20 }),
      ],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 2000,
    });
    expect(arrived.unread.map((item) => item.key)).toEqual([
      unreadReplyKey("ws-a", tA, "m1"),
      unreadReplyKey("ws-b", tB, "m1"),
      unreadTaskKey("ws-b", tid("w1"), 20),
    ]);

    // Opening the chat on Alpha clears ONLY Alpha's reply, keeping Beta's reply and done task.
    const openedAlpha = stepUnread(arrived, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m1", text: "Alpha new reply", settled: true },
        },
        {
          threadId: tB,
          loaded: true,
          workspaceId: "ws-b",
          workspace: "Beta",
          reply: { id: "m1", text: "Beta new reply", settled: true },
        },
      ],
      tasks: [
        doneTask("w0", { workspaceId: "ws-a", workspace: "Alpha", at: 10 }),
        doneTask("w1", { workspaceId: "ws-b", workspace: "Beta", at: 20 }),
      ],
      reading: { open: true, sheet: undefined, activeThreadId: tA },
      now: 3000,
    });
    expect(openedAlpha.unread.map((item) => item.key)).toEqual([
      unreadReplyKey("ws-b", tB, "m1"),
      unreadTaskKey("ws-b", tid("w1"), 20),
    ]);

    // Opening Beta's reply sheet clears ONLY Beta's reply, keeping the done task unread.
    const openedBetaReply = stepUnread(openedAlpha, {
      threads: [],
      tasks: undefined,
      reading: {
        open: true,
        sheet: { kind: "reply", threadId: tB, messageId: "m1", title: "Beta new reply" },
        activeThreadId: tA,
      },
      now: 4000,
    });
    expect(openedBetaReply.unread.map((item) => item.key)).toEqual([
      unreadTaskKey("ws-b", tid("w1"), 20),
    ]);

    // Explicit markUnreadRead clears the last item.
    const cleared = markUnreadRead(openedBetaReply, unreadTaskKey("ws-b", tid("w1"), 20));
    expect(cleared.unread).toEqual([]);
  });

  it("does not clear unread replies when opening a decide sheet instead of the chat", () => {
    const tA = tid("t-a");
    const loaded = stepUnread(EMPTY_UNREAD, {
      threads: [{ threadId: tA, loaded: true, workspaceId: "ws-a", workspace: "Alpha" }],
      tasks: [],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 100,
    });
    const arrived = stepUnread(loaded, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m2", text: "Finished review", settled: true },
        },
      ],
      tasks: [],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 200,
    });
    const inDecide = stepUnread(arrived, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m2", text: "Finished review", settled: true },
        },
      ],
      tasks: [],
      reading: { open: true, sheet: { kind: "decide", start: "ask-1" }, activeThreadId: tA },
      now: 300,
    });
    expect(inDecide.unread).toHaveLength(1);
  });

  it("waits for a streaming reply to settle before marking it unread", () => {
    const tA = tid("t-a");
    const streaming = stepUnread(EMPTY_UNREAD, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          reply: { id: "m3", text: "Partial...", settled: false },
        },
      ],
      tasks: [],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 100,
    });
    expect(streaming.unread).toEqual([]);
    const settled = stepUnread(streaming, {
      threads: [
        {
          threadId: tA,
          loaded: true,
          reply: { id: "m3", text: "Partial... done.", settled: true },
        },
      ],
      tasks: [],
      reading: { open: false, sheet: undefined, activeThreadId: tA },
      now: 200,
    });
    expect(settled.unread).toHaveLength(1);
    expect(settled.unread[0]?.text).toBe("Partial... done.");
  });
});

describe("noticeUrgent", () => {
  it("alerts each urgent event once and does not replay after flicker or reload baseline", () => {
    const existing = askItem("a0", "Old ask", { workspaceId: wid("ws-a"), threadId: tid("t-a") });
    const base = noticeUrgent(EMPTY_URGENT, {
      loaded: true,
      tasksLoaded: true,
      needs: [existing],
      tasks: [failedTask("f0", { workspaceId: "ws-a" })],
    });
    expect(base.fresh).toEqual([]);

    const freshAsk = askItem("a1", "Allow push?", {
      workspaceId: wid("ws-b"),
      workspace: "Beta",
      threadId: tid("t-b"),
    });
    const first = noticeUrgent(base.state, {
      loaded: true,
      tasksLoaded: true,
      needs: [existing, freshAsk],
      tasks: [failedTask("f0", { workspaceId: "ws-a" }), failedTask("f1", { workspaceId: "ws-b" })],
    });
    expect(first.fresh.map((d) => d.tone)).toEqual(["needs", "failed"]);

    // Flicker away and return: must NOT replay the same event.
    const gone = noticeUrgent(first.state, {
      loaded: true,
      tasksLoaded: true,
      needs: [existing],
      tasks: [failedTask("f0", { workspaceId: "ws-a" })],
    });
    const back = noticeUrgent(gone.state, {
      loaded: true,
      tasksLoaded: true,
      needs: [existing, freshAsk],
      tasks: [failedTask("f0", { workspaceId: "ws-a" }), failedTask("f1", { workspaceId: "ws-b" })],
    });
    expect(back.fresh).toEqual([]);
  });
});

describe("useDrop alert deduplication and quiet mode", () => {
  const notify = vi.fn();
  const withdrawNotification = vi.fn();

  beforeEach(() => {
    notify.mockReset();
    withdrawNotification.mockReset();
    useCompanion.setState({ pings: true, dismissed: [] });
    Object.defineProperty(window, "gram", {
      configurable: true,
      value: {
        notify,
        withdrawNotification,
        companion: { isWindow: true },
      },
    });
  });

  afterEach(() => {
    delete (window as unknown as { gram?: unknown }).gram;
  });

  it("keeps ordinary completions quiet and deduplicates card and OS alerts by event", () => {
    const tA = tid("t-a");
    const baseObserved: ObservedThread[] = [
      { threadId: tA, loaded: true, workspaceId: "ws-a", workspace: "Alpha" },
    ];
    const { result, rerender } = renderHook(
      (props: {
        open: boolean;
        quiet: boolean;
        needs: readonly NeedsYouItem[];
        tasks: readonly CompanionTask[];
        observed: readonly ObservedThread[];
      }) =>
        useDrop({
          open: props.open,
          sheet: undefined,
          activeThreadId: tA,
          loaded: true,
          reply: undefined,
          replies: undefined,
          observed: props.observed,
          settled: true,
          needs: props.needs,
          tasks: props.tasks,
          quiet: props.quiet,
        }),
      {
        initialProps: {
          open: false,
          quiet: false,
          needs: [] as readonly NeedsYouItem[],
          tasks: [] as readonly CompanionTask[],
          observed: baseObserved,
        },
      },
    );

    // Ordinary completion (reply + done task): quiet badge/unread only, zero drop card or OS alert.
    rerender({
      open: false,
      quiet: false,
      needs: [],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    expect(result.current.shown).toBeUndefined();
    expect(result.current.unseen).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();

    // Urgent ask arrives: one drop card, one OS notification.
    const ask1 = askItem("ask-1", "Run deploy?", {
      workspaceId: wid("ws-a"),
      workspace: "Alpha",
      threadId: tA,
    });
    rerender({
      open: false,
      quiet: false,
      needs: [ask1],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    expect(result.current.shown?.key).toBe("ask-1");
    expect(notify).toHaveBeenCalledTimes(1);
    const sentId = `companion:${urgentEventKey(result.current.shown!)}`;
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ id: sentId }));

    // Entering quiet hides card & withdraws OS notification; leaving quiet does NOT duplicate OS alert.
    rerender({
      open: false,
      quiet: true,
      needs: [ask1],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    expect(result.current.shown).toBeUndefined();
    expect(withdrawNotification).toHaveBeenCalledWith(sentId);

    rerender({
      open: false,
      quiet: false,
      needs: [ask1],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    expect(notify).toHaveBeenCalledTimes(1);

    // Opening the companion dismisses the standing card so closing never replays it.
    rerender({
      open: true,
      quiet: false,
      needs: [ask1],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    rerender({
      open: false,
      quiet: false,
      needs: [ask1],
      tasks: [doneTask("w-done", { workspaceId: "ws-a", workspace: "Alpha" })],
      observed: [
        {
          threadId: tA,
          loaded: true,
          workspaceId: "ws-a",
          workspace: "Alpha",
          reply: { id: "m-quiet", text: "All tests green.", settled: true },
        },
      ],
    });
    expect(result.current.shown).toBeUndefined();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("never replays a stale urgent alert resolved during quiet mode", () => {
    const tA = tid("t-a");
    const askQuiet = askItem("ask-quiet", "Approve migration?", {
      workspaceId: wid("ws-a"),
      threadId: tA,
    });
    const { result, rerender } = renderHook(
      (props: { quiet: boolean; needs: readonly NeedsYouItem[] }) =>
        useDrop({
          open: false,
          sheet: undefined,
          activeThreadId: tA,
          loaded: true,
          reply: undefined,
          replies: undefined,
          observed: [{ threadId: tA, loaded: true, workspaceId: "ws-a" }],
          settled: true,
          needs: props.needs,
          tasks: [],
          quiet: props.quiet,
        }),
      { initialProps: { quiet: true, needs: [] as readonly NeedsYouItem[] } },
    );

    // Ask arrives while quiet: held in waiting, no card, no OS alert.
    rerender({ quiet: true, needs: [askQuiet] });
    expect(result.current.shown).toBeUndefined();
    expect(result.current.waiting).toBe(1);
    expect(notify).not.toHaveBeenCalled();

    // Ask is answered while still quiet, then quiet ends: zero replay.
    rerender({ quiet: true, needs: [] });
    rerender({ quiet: false, needs: [] });
    expect(result.current.shown).toBeUndefined();
    expect(result.current.waiting).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("accessible button label and protected hover hint", () => {
  it("announces unread counts aloud and keeps approval priority without hiding unread results", () => {
    expect(
      avatarAccessibleLabel({
        state: "idle",
        asks: false,
        label: undefined,
        open: false,
        counts: { asking: 0, stuck: 0, waiting: 0, unreadReplies: 1, unreadDone: 0 },
      }),
    ).toBe("Gram, 1 reply ready. Open the companion");

    expect(
      avatarAccessibleLabel({
        state: "needs",
        asks: true,
        label: undefined,
        open: false,
        counts: { asking: 2, stuck: 0, waiting: 0, unreadReplies: 1, unreadDone: 1 },
      }),
    ).toBe("Gram is waiting for you, 2 asks waiting, 2 results ready. Open the companion");

    // Quiet/sharing strips private tool label and uses generic quiet wording + counts.
    const sharingLabel = avatarAccessibleLabel({
      state: "working",
      asks: false,
      label: "Editing secret-payroll.csv",
      open: false,
      counts: { asking: 0, stuck: 0, waiting: 1, unreadReplies: 1, unreadDone: 0 },
      quiet: "sharing",
    });
    expect(sharingLabel).toBe(
      "Gram, quiet while sharing, 1 waiting, 1 reply ready. Open the companion",
    );
    expect(sharingLabel).not.toContain("secret-payroll");
  });

  it("hides reply excerpts, workspace names and tool labels in hover hint during quiet or sharing", () => {
    const unseen = [
      {
        key: "reply:ws-a:t-a:m1",
        tone: "reply" as const,
        workspaceId: "ws-a",
        workspace: "SecretClient",
        threadId: tid("t-a"),
        eventId: "m1",
        title: "Private summary",
        text: "Confidential salary report ready",
        at: 100,
      },
    ];
    for (const quiet of ["sharing", "dnd", "meeting", "fullscreen"] as const) {
      const hint = avatarHint({
        fileOver: false,
        quiet,
        dndUntil: "until 15:00",
        waiting: 1,
        asking: 0,
        stuck: 0,
        unseen,
        toolLabel: "Reading private-keys.txt",
        state: "working",
        tasksSummary: "1 running",
      });
      expect(hint).not.toContain("SecretClient");
      expect(hint).not.toContain("Confidential");
      expect(hint).not.toContain("private-keys");
      expect(hint).toContain("1 reply ready");
    }

    const calmHint = avatarHint({
      fileOver: false,
      quiet: undefined,
      dndUntil: undefined,
      waiting: 0,
      asking: 0,
      stuck: 0,
      unseen,
      toolLabel: undefined,
      state: "idle",
      tasksSummary: undefined,
    });
    expect(calmHint).toContain("SecretClient");
    expect(calmHint).toContain("Confidential salary report ready");
  });
});

describe("spoken replies protection", () => {
  it("suppresses speech while quiet or disabled, skips baselines and thread switches, and never replays", () => {
    const tA = tid("t-a");
    const tB = tid("t-b");
    const base = stepSpokenReply(EMPTY_SPEECH_TRACKER, {
      reply: { id: "m0", text: "Old reply", settled: true, threadId: tA, workspaceId: "ws-a" },
      loaded: true,
      enabled: true,
      quiet: false,
    });
    expect(base.say).toBeUndefined();

    // New reply during quiet/sharing is suppressed and recorded so it never replays later.
    const duringQuiet = stepSpokenReply(base.tracker, {
      reply: {
        id: "m1",
        text: "Private result while sharing.",
        settled: true,
        threadId: tA,
        workspaceId: "ws-a",
      },
      loaded: true,
      enabled: true,
      quiet: true,
    });
    expect(duringQuiet.say).toBeUndefined();

    const afterQuiet = stepSpokenReply(duringQuiet.tracker, {
      reply: {
        id: "m1",
        text: "Private result while sharing.",
        settled: true,
        threadId: tA,
        workspaceId: "ws-a",
      },
      loaded: true,
      enabled: true,
      quiet: false,
    });
    expect(afterQuiet.say).toBeUndefined();

    // Switching to another thread with an existing reply never speaks historical text.
    const switched = stepSpokenReply(afterQuiet.tracker, {
      reply: {
        id: "mb0",
        text: "Old beta reply.",
        settled: true,
        threadId: tB,
        workspaceId: "ws-b",
      },
      loaded: true,
      enabled: true,
      quiet: false,
    });
    expect(switched.say).toBeUndefined();

    // A fresh reply when calm and opted-in DOES speak.
    const freshCalm = stepSpokenReply(switched.tracker, {
      reply: {
        id: "mb1",
        text: "Checks passed.",
        settled: true,
        threadId: tB,
        workspaceId: "ws-b",
      },
      loaded: true,
      enabled: true,
      quiet: false,
    });
    expect(freshCalm.say).toBe("Checks passed.");

    // Opt-in off never speaks.
    const optOut = stepSpokenReply(freshCalm.tracker, {
      reply: { id: "mb2", text: "Silent reply.", settled: true, threadId: tB, workspaceId: "ws-b" },
      loaded: true,
      enabled: false,
      quiet: false,
    });
    expect(optOut.say).toBeUndefined();
  });

  it("hushes active speech immediately when quiet mode or sharing starts", () => {
    const speak = vi.fn();
    const cancel = vi.fn();
    const origSynth = window.speechSynthesis;
    const origUtterance = window.SpeechSynthesisUtterance;
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { speak, cancel },
    });
    class FakeUtterance {
      readonly text: string;
      constructor(text: string) {
        this.text = text;
      }
    }
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: FakeUtterance,
    });
    useServerSettings.setState({
      settings: { voice: { speakReplies: true } } as never,
    });

    try {
      const tA = tid("t-a");
      const { rerender } = renderHook(
        (props: {
          reply: { id: string; text: string; settled: boolean; threadId: ThreadId } | undefined;
          quiet: boolean;
        }) => useSpokenReplies(props.reply, { loaded: true, quiet: props.quiet }),
        {
          initialProps: {
            reply: { id: "m0", text: "Initial", settled: true, threadId: tA },
            quiet: false,
          },
        },
      );
      expect(speak).not.toHaveBeenCalled();

      rerender({
        reply: { id: "m1", text: "Finished build.", settled: true, threadId: tA },
        quiet: false,
      });
      expect(speak).toHaveBeenCalledTimes(1);

      act(() => {
        rerender({
          reply: { id: "m1", text: "Finished build.", settled: true, threadId: tA },
          quiet: true,
        });
      });
      expect(cancel).toHaveBeenCalled();

      rerender({
        reply: { id: "m2", text: "Secret while sharing.", settled: true, threadId: tA },
        quiet: true,
      });
      expect(speak).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, "speechSynthesis", { configurable: true, value: origSynth });
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        configurable: true,
        value: origUtterance,
      });
    }
  });
});
