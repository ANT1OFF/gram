// @vitest-environment happy-dom
import { DEFAULT_SETTINGS, type ThreadId } from "@gram/contracts";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { useServerSettings } from "@/settings-sync/store";
import { useDraftStore } from "@/stores/drafts";
import { useThreadsStore } from "@/stores/threads";

import { Composer } from "./composer";
import { putBack, resetOutgoing } from "./outgoing-kit";

const THREAD = "t-send-recovery" as ThreadId;
const OTHER = "t-other-draft" as ThreadId;
const setup = async () => {
  // Offline discovery/auth are explicitly unavailable; only controlled RPCs accept input.
  sessionStorage.setItem("gram.mock.sessionExpired", "0");
  sessionStorage.setItem("gram.mock.agentRuntimes", JSON.stringify({ agents: [] }));
  sessionStorage.setItem(
    "gram.mock.launchChecks",
    JSON.stringify({
      tools: [],
      claudeSignIn: "notSignedIn",
      codexSignIn: "notSignedIn",
      ghSignedIn: false,
      agentsInUse: [],
    }),
  );
  useServerSettings.setState({ settings: DEFAULT_SETTINGS });
  useThreadsStore.setState({
    byId: {
      [THREAD]: {
        status: "running",
        capabilities: { steer: true },
        thread: { id: THREAD, checkout: { path: "/invented/repo" } },
      },
    } as never,
  });
  useDraftStore.getState().setText(OTHER, "Other thread's draft");
  const api = createMockApi({ speed: 0, autoplay: false, agents: [], persist: false });
  const upload = vi.spyOn(api, "uploadAttachment").mockImplementation(async (_, file) => ({
    path: `/invented/attachments/${file.name}`,
    name: file.name,
    mediaType: file.mediaType,
  }));
  const send = vi.spyOn(api, "send").mockResolvedValue({ queued: true });
  const steer = vi.spyOn(api, "steer").mockResolvedValue(undefined);
  const { router } = await renderInRouter(<Composer threadId={THREAD} focused />, {
    api,
    path: `/t/${THREAD}`,
  });
  const textarea = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  const paste = async (name: string) => {
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [new File(["invented notes"], name, { type: "text/plain" })],
        getData: () => "",
      },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: `Remove ${name}` })).toBeTruthy(),
    );
    await waitFor(() =>
      expect(
        screen
          .getAllByTestId("attachment-chip")
          .every((chip) => chip.getAttribute("data-status") === "ready"),
      ).toBe(true),
    );
  };
  return { api, send, steer, upload, textarea, paste, router };
};
// While the turn takes input the button steers; ⌥-click queues.
const queue = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Steer$/ }), { altKey: true });
const newDraft = () => {
  fireEvent.contextMenu(screen.getByTestId("send-menu-trigger"));
  fireEvent.click(screen.getByRole("menuitem", { name: /Send and start a new draft/ }));
};
afterEach(() => {
  cleanup();
  resetOutgoing();
  useDraftStore.setState({ text: {}, edits: {} });
  useThreadsStore.setState({ byId: {} });
  vi.restoreAllMocks();
});

describe("failed send draft recovery", () => {
  it("restores original attachment references alongside a newer draft, then retries once", async () => {
    const { send, upload, textarea, paste } = await setup();
    const pending = Promise.withResolvers<{ queued: boolean }>();
    send.mockReturnValueOnce(pending.promise);
    fireEvent.change(textarea, { target: { value: "First direction" } });
    await paste("first.txt");
    queue();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const original = send.mock.calls[0]![1].attachments![0]!;
    expect(textarea.value).toBe("");
    expect(screen.queryByTestId("attachment-chip")).toBeNull();
    fireEvent.change(textarea, { target: { value: "Newer direction" } });
    await paste("newer.txt");
    await act(async () => pending.reject(new Error("synthetic offline refusal")));
    // What is being written stays as it is until the person asks for the failed one back.
    expect(textarea.value).toBe("Newer direction");
    await putBack("synthetic offline refusal");
    expect(textarea.value).toBe("First direction\n\nNewer direction");
    expect(screen.getAllByTestId("attachment-chip")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Remove first.txt" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove newer.txt" })).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(useDraftStore.getState().text[OTHER]).toBe("Other thread's draft");
    queue();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]![1]).toEqual({
      text: "First direction\n\nNewer direction",
      attachments: expect.arrayContaining([
        original,
        expect.objectContaining({ name: "newer.txt" }),
      ]),
    });
    expect(send.mock.calls[1]![1].attachments).toHaveLength(2);
    expect(textarea.value).toBe("");
    expect(screen.queryByTestId("attachment-chip")).toBeNull();
  });

  it("restores an attachment-only draft when rewind fails without sending", async () => {
    const { api, send, textarea, paste } = await setup();
    useDraftStore
      .getState()
      .startEdit(THREAD, "", { messageId: "old-message" as never, files: false });
    const rewind = vi
      .spyOn(api, "rewind")
      .mockRejectedValueOnce(new Error("synthetic rewind refusal"));
    await paste("only.txt");
    queue();
    await putBack("synthetic rewind refusal");
    expect(rewind).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(textarea.value).toBe("");
    expect(screen.getByRole("button", { name: "Remove only.txt" })).toBeTruthy();
    expect(useDraftStore.getState().edits[THREAD]).toBeDefined();
  });

  it("sends what the desktop app says for a message, mid-turn and queued alike", async () => {
    const { send, steer, textarea } = await setup();
    const grant = { grant: {}, signature: "s" } as never;
    const withGrant = {
      deviceGrant: grant,
      clientMessageId: expect.any(String),
      arrivesAs: expect.any(Function),
      once: true,
    };
    vi.stubGlobal("gramHostedSite", {
      turnGrant: async () => null,
      turnNote: async () => ({ grant }),
    });
    try {
      fireEvent.change(textarea, { target: { value: "try it on my computer" } });
      fireEvent.click(screen.getByRole("button", { name: "Steer" }));
      await waitFor(() => expect(steer).toHaveBeenCalledOnce());
      expect(steer.mock.lastCall).toEqual([THREAD, expect.anything(), withGrant]);
      fireEvent.change(textarea, { target: { value: "and this after" } });
      queue();
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(send.mock.lastCall).toEqual([THREAD, expect.anything(), withGrant]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("returns steer attachments exactly once through the same recovery path", async () => {
    const { steer, paste } = await setup();
    steer.mockRejectedValueOnce(new Error("synthetic steer refusal"));
    await paste("steer.txt");
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
    await putBack("synthetic steer refusal");
    expect(screen.getAllByTestId("attachment-chip")).toHaveLength(1);
    expect(steer.mock.calls[0]![1].attachments).toHaveLength(1);
  });

  it("stays in the thread after Send and start a new draft fails, then navigates on success", async () => {
    const { send, textarea, paste, router } = await setup();
    send.mockRejectedValueOnce(new Error("synthetic send refusal"));
    fireEvent.change(textarea, { target: { value: "Keep this draft" } });
    await paste("keep.txt");
    newDraft();
    await putBack("synthetic send refusal");
    expect(router.state.location.pathname).toBe(`/t/${THREAD}`);
    expect(textarea.value).toBe("Keep this draft");
    expect(screen.getByRole("button", { name: "Remove keep.txt" })).toBeTruthy();
    newDraft();
    await waitFor(() => expect(router.state.location.pathname).toBe("/new"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![1].attachments).toEqual(send.mock.calls[0]![1].attachments);
  });
});
