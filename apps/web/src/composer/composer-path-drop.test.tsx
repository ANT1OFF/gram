// @vitest-environment happy-dom
import type { ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { renderInRouter } from "@/panels/test-utils";
import { useDraftStore } from "@/stores/drafts";
import { useThreadsStore } from "@/stores/threads";

import { Composer } from "./composer";
import { PATH_DRAG_TYPE } from "./path-drag";

const THREAD = "t-flaky" as ThreadId;
const ROOT = "/Users/dev/code/api/.worktrees/fix-flaky-retry";

const setup = async () => {
  useThreadsStore.setState({
    byId: {
      [THREAD]: { status: "idle", thread: { id: THREAD, checkout: { path: ROOT } } },
    } as never,
  });
  const api = createMockApi({ speed: 0, autoplay: false });
  const upload = vi.spyOn(api, "uploadAttachment");
  await renderInRouter(<Composer threadId={THREAD} focused />, { api, path: `/t/${THREAD}` });
  const composer = screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
  const slab = composer.closest<HTMLElement>('[data-surface="composer"]')!;
  return { composer, slab, upload };
};

const drop = (slab: HTMLElement, threadId: string, path: string, kind = "file") => {
  const payload = JSON.stringify({ threadId, path, kind });
  const dataTransfer = {
    types: [PATH_DRAG_TYPE, "text/plain"],
    files: [],
    getData: (type: string) =>
      type === PATH_DRAG_TYPE ? payload : type === "text/plain" ? path : "",
  };
  fireEvent.dragEnter(slab, { dataTransfer });
  fireEvent.drop(slab, { dataTransfer });
};

afterEach(() => {
  cleanup();
  useThreadsStore.setState({ byId: {} });
  useDraftStore.setState({ text: {} });
});

describe("Composer path drops", () => {
  it("puts a file dragged from this thread's Files at the caret as a mention, not an upload", async () => {
    const { composer, slab, upload } = await setup();
    fireEvent.change(composer, { target: { value: "look at  please" } });
    composer.setSelectionRange(8, 8);
    drop(slab, THREAD, `${ROOT}/src/retry.ts`);
    await waitFor(() => expect(composer.value).toBe("look at @src/retry.ts please"));
    drop(slab, THREAD, `${ROOT}/src`, "dir");
    await waitFor(() => expect(composer.value).toContain("@src/ "));
    expect(upload).not.toHaveBeenCalled();
    expect(slab.dataset["dragging"]).toBeUndefined();
  });

  it("refuses a row of another thread's, leaving the draft as it was", async () => {
    const { composer, slab, upload } = await setup();
    fireEvent.change(composer, { target: { value: "draft" } });
    drop(slab, "t-other", "/elsewhere/src/a.ts");
    expect(await screen.findByText(/another thread's folder/)).toBeTruthy();
    expect(composer.value).toBe("draft");
    expect(upload).not.toHaveBeenCalled();
  });
});
