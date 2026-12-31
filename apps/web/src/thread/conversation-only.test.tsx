// @vitest-environment happy-dom
import { APP_NOTE, type GramUIMessage, type ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render as renderPlain, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithRouter } from "@/panels/test-utils";
import { ACTIVITY_DEFAULT, useActivity } from "@/stores/activity";

import { isNotice, isWork, leavesOut, showsInConversation } from "./conversation-only";
import { ActivityButton } from "./activity-toggle";
import { MessageBlock } from "./message-block";
import { WorkingLine } from "./working-line";

const T = "t-conversation" as ThreadId;

const bash = (id: string, command: string) =>
  ({
    type: "tool-Bash",
    toolCallId: id,
    state: "output-available",
    input: { command },
    output: "ok",
  }) as GramUIMessage["parts"][number];

const reply = (id: string, parts: GramUIMessage["parts"]): GramUIMessage => ({
  id,
  role: "assistant",
  parts,
});

const render = (message: GramUIMessage, api: object = {}) =>
  renderWithRouter(
    <MessageBlock
      threadId={T}
      message={message}
      streamingIds={new Set()}
      subagents={new Map()}
      subagentUsage={new Map()}
    />,
    api,
  );

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const STORED = "/data/attachments/t-conversation/tool-0123456789abcdef.png";
/** A screenshot a tool call returned: the call, then the image the server stored for it. */
const screenshot = (id: string): GramUIMessage["parts"] => [
  {
    type: "tool-Read",
    toolCallId: id,
    state: "output-available",
    input: { file_path: "/repo/shot.png" },
    output: { type: "image", file: { type: "image/png" } },
  },
  {
    type: "data-tool-image",
    data: { toolCallId: id, mediaType: "image/png", size: 68, path: STORED },
  },
];

afterEach(() => {
  cleanup();
  useActivity.setState(ACTIVITY_DEFAULT);
});

describe("what a transcript without activity leaves out", () => {
  it("counts tool calls, reasoning and memory changes as work, and words and cards as not", () => {
    expect(isWork(bash("c1", "bun test"))).toBe(true);
    expect(isWork({ type: "reasoning", text: "hm", state: "done" })).toBe(true);
    expect(isWork({ type: "text", text: "Done." })).toBe(false);
    expect(isWork({ type: "step-start" })).toBe(false);
  });

  it("draws no row for a reply of nothing but work", () => {
    expect(
      showsInConversation(
        reply("m1", [{ type: "step-start" }, bash("c1", "bun test"), { type: "text", text: " " }]),
      ),
    ).toBe(false);
    expect(
      showsInConversation(reply("m2", [bash("c1", "bun test"), { type: "text", text: "Hi" }])),
    ).toBe(true);
    expect(showsInConversation({ id: "u", role: "user", parts: [] })).toBe(true);
  });

  it("keeps a reply whose only trace is a Markdown file it wrote", () => {
    const wrote = {
      type: "tool-Write",
      toolCallId: "w1",
      state: "output-available",
      input: { file_path: "/repo/notes.md", content: "# Notes" },
      output: "ok",
    } as GramUIMessage["parts"][number];
    expect(showsInConversation(reply("m3", [wrote]))).toBe(true);
  });
});

describe("a reply in a transcript without activity", () => {
  const message = reply("m1", [
    { type: "text", text: "I'll run the tests." },
    bash("c1", "bun test retry"),
    bash("c2", "git status"),
    { type: "text", text: "Both cases pass." },
  ]);

  it("shows its tool calls while the mode is off", async () => {
    render(message);
    expect(await screen.findByText("Both cases pass.")).toBeTruthy();
    expect(screen.getByTestId("tool-group")).toBeTruthy();
  });

  it("shows every word and none of the calls while it is on", async () => {
    useActivity.setState({ thread: false });
    render(message);
    expect(await screen.findByText("Both cases pass.")).toBeTruthy();
    expect(screen.getByText("I'll run the tests.")).toBeTruthy();
    expect(screen.queryByTestId("tool-group")).toBeNull();
    expect(screen.queryByText(/bun test retry/)).toBeNull();
  });

  it("draws nothing for a reply that was only calls", () => {
    useActivity.setState({ thread: false });
    render(reply("m2", [bash("c1", "bun test retry")]));
    expect(screen.queryByTestId("message-assistant")).toBeNull();
  });
});

describe("an image a tool call returned", () => {
  it("keeps a reply that is only a call with an image", () => {
    expect(showsInConversation(reply("m4", screenshot("r1")))).toBe(true);
  });

  it("stays as a thumbnail where the call was, without the call's row", async () => {
    useActivity.setState({ thread: false });
    const readAttachment = vi.fn(async (_thread: ThreadId, path: string) => ({
      path,
      mediaType: "image/png",
      size: 68,
      tooLarge: false,
      base64: PNG,
    }));
    render(reply("m5", [...screenshot("r1"), { type: "text", text: "A checkerboard." }]), {
      readAttachment,
    });
    const thumbnail = await screen.findByTestId("attachment-thumbnail");
    expect(readAttachment).toHaveBeenCalledWith(T, STORED);
    expect(thumbnail.getAttribute("aria-label")).toBe("Open shot.png");
    expect(screen.getByTestId("tool-images").dataset["size"]).toBe("thumbnail");
    expect(screen.queryByTestId("tool-card")).toBeNull();
  });
});

/** A data part of a type, its data left empty: only its type is read here. */
const part = (type: string) => ({ type, data: {} }) as unknown as GramUIMessage["parts"][number];

describe("what a focused transcript leaves around the conversation", () => {
  const digest: GramUIMessage = {
    id: "u-digest",
    role: "user",
    parts: [{ type: "text", text: "3 threads changed" }, part("data-orchestration-digest")],
  };

  it("leaves out Gram's bookkeeping and keeps failures, questions and cards", () => {
    for (const type of [
      "data-compaction",
      "data-session-restart",
      "data-turn-undo",
      "data-wait",
      "data-babysit-report",
      "data-dream-report",
      "data-handoff",
    ]) {
      expect(leavesOut(part(type)), type).toBe(true);
    }
    for (const type of [
      "data-agent-error",
      "data-task-chip",
      "data-widget",
      "data-number-goal",
      "data-worker-question",
      "data-mock",
      "data-doc",
    ]) {
      expect(leavesOut(part(type)), type).toBe(false);
    }
  });

  it("draws no row for a digest, a review monitor's notice or a reply of only a compaction", () => {
    expect(isNotice(digest)).toBe(true);
    expect(showsInConversation(digest)).toBe(false);
    expect(
      showsInConversation({ id: "u-review", role: "user", parts: [part("data-review-notice")] }),
    ).toBe(false);
    expect(showsInConversation(reply("m-compact", [part("data-compaction")]))).toBe(false);
    expect(
      showsInConversation({ id: "u-said", role: "user", parts: [{ type: "text", text: "Hi" }] }),
    ).toBe(true);
  });

  const note: GramUIMessage = {
    id: "u-note",
    role: "user",
    metadata: { author: "server" },
    parts: [
      { type: "text", text: `${APP_NOTE} It is not from a person in this thread.\n\nGo on.` },
    ],
  };

  it("keeps an app's note to the agent out of what was said, and folds it with activity on", () => {
    expect(showsInConversation(note)).toBe(false);
    expect(showsInConversation({ ...note, metadata: { author: "user" } })).toBe(true);
    useActivity.setState({ thread: true });
    render(note);
    expect(screen.queryByTestId("message-user")).toBeNull();
    expect(screen.getByTestId("app-note").hasAttribute("open")).toBe(false);
    expect(screen.getByText("The agent was told what changed")).toBeDefined();
  });

  it("renders nothing for the digest while the mode is on", () => {
    useActivity.setState({ thread: false });
    render(digest);
    expect(screen.queryByTestId("message-user")).toBeNull();
    expect(screen.queryByText("3 threads changed")).toBeNull();
  });
});

describe("the switch", () => {
  it("says whether activity shows, and turns it over", () => {
    renderPlain(<ActivityButton threadId={T} />);
    const button = screen.getByRole("button", { name: "Show activity" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(useActivity.getState()).toMatchObject({ thread: false, orchestrator: false });
  });
});

describe("the working line", () => {
  it("says how long the turn has run, and no time when its start isn't known", () => {
    renderPlain(<WorkingLine since={Date.now() - 41_000} />);
    expect(screen.getByTestId("working-line").textContent).toBe("Working41s");
    cleanup();
    renderPlain(<WorkingLine since={0} />);
    expect(screen.getByTestId("working-line").textContent).toBe("Working");
  });
});
