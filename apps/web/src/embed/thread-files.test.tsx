// @vitest-environment happy-dom
/* oxlint-disable anti-slop/no-module-mocking -- happy-dom has no socket */
import { InvalidState } from "@gram/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import type { ConnectionMonitor, ConnectionState } from "@/api/types";
import { resetFilesStore, useFilesStore } from "@/panels/files/files-store";
import { useDraftStore } from "@/stores/drafts";
import { useThreadsStore } from "@/stores/threads";

import type { ThreadFilesProps } from "./contract";
import { ThreadFiles } from "./thread-files";

const FLAKY = "t-flaky";
/** One the mock wasn't seeded with, which it makes up across two repositories. */
const SPANNING = "seed.docs";
const ROOT = "/Users/dev/code/api/.worktrees/fix-flaky-retry";
const WEB = "/Users/dev/code/web/.worktrees/fix-standing-in";
const rpc = vi.hoisted(() => ({ createRpcApi: vi.fn() }));
vi.mock("@/api/rpc", () => rpc);

const connection = () => {
  const api = createMockApi({ speed: 0, autoplay: false, standIns: true });
  return Object.assign(api, { close: vi.fn() });
};
let api: ReturnType<typeof connection>;
const pane = (props: Partial<ThreadFilesProps> = {}) => (
  <ThreadFiles threadId={FLAKY} server={{ base: "/cells/acme/" }} {...props} />
);

beforeEach(() => {
  api = connection();
  rpc.createRpcApi.mockImplementation(async () => api);
});
afterEach(() => {
  cleanup();
  resetFilesStore();
  rpc.createRpcApi.mockReset();
});

const preview = () => screen.findByTestId("file-preview");
const typed = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: /^(Filter|Search in) files$/ }), {
    target: { value },
  });

it("shows the thread's files over a connection of its own, and leaves the app's threads alone", async () => {
  const before = useThreadsStore.getState();
  const { unmount } = render(pane());
  fireEvent.click(await screen.findByRole("treeitem", { name: "src" }));
  fireEvent.click(await screen.findByRole("treeitem", { name: "retry.ts" }));
  await waitFor(async () =>
    expect((await preview()).textContent).toContain("export async function retry"),
  );
  typed("retry");
  unmount();
  expect(api.close).toHaveBeenCalledOnce();
  expect(useThreadsStore.getState()).toBe(before);
  expect(useFilesStore.getState()).toMatchObject({ filter: "", mode: "names" });
  // The file is still open the next time.
  render(pane());
  expect(within(await preview()).getByText("src/retry.ts")).toBeTruthy();
});

it("offers nothing that needs the app or the person's own computer", async () => {
  render(pane({ open: { id: "1", path: "docs/architecture.md" } }));
  const shown = await preview();
  await screen.findByTestId("markdown-preview");
  for (const name of [/editor/i, /finder|explorer|file manager/i, /mention/i])
    expect(within(shown).queryByRole("button", { name })).toBeNull();
  // A link in the file asks first, as in the app, though no app is there to ask.
  fireEvent.click(await screen.findByRole("button", { name: "upstream docs" }));
  await screen.findByTestId("link-dialog");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByTestId("link-dialog")).toBeNull());
});

it("opens the path it is given, and the next one while it is open", async () => {
  const { rerender } = render(pane({ open: { id: "1", path: "src/retry.ts" } }));
  expect(within(await preview()).getByText("src/retry.ts")).toBeTruthy();
  expect(await screen.findByRole("treeitem", { name: "clock.ts" })).toBeTruthy();

  rerender(pane({ open: { id: "2", path: "README.md" } }));
  await waitFor(async () => expect(within(await preview()).getByText("README.md")).toBeTruthy());

  act(() => useFilesStore.getState().select(FLAKY, `${ROOT}/package.json`));
  rerender(pane({ open: { id: "2", path: "README.md" }, onMention: vi.fn() }));
  expect(within(await preview()).getByText("package.json")).toBeTruthy();
  rerender(pane({ open: { id: "3", path: "README.md" } }));
  await waitFor(async () => expect(within(await preview()).getByText("README.md")).toBeTruthy());
  rerender(pane({ open: { id: "4", path: "docs/" } }));
  expect(await screen.findByRole("treeitem", { name: "guide.md" })).toBeTruthy();
});

it("opens a folder named without a slash, and a file at a line", async () => {
  const { rerender } = render(pane({ open: { id: "1", path: "docs" } }));
  expect(await screen.findByRole("treeitem", { name: "guide.md" })).toBeTruthy();
  expect(screen.queryByTestId("file-preview")).toBeNull();
  rerender(pane({ open: { id: "2", path: "src/retry.ts:3" } }));
  expect(within(await preview()).getByText("src/retry.ts")).toBeTruthy();
  expect(useFilesStore.getState().byThread[FLAKY]?.line).toBe(3);
});

it("carries on from the list a page showed until then", async () => {
  const onShown = vi.fn(() => ({ filter: "clock", focused: true, folders: ["docs"] }));
  const { rerender } = render(pane({ onShown }));
  expect(await screen.findByRole("treeitem", { name: "src/clock.ts" })).toBeTruthy();
  const filter = screen.getByRole<HTMLInputElement>("textbox", { name: "Filter files" });
  expect(document.activeElement).toBe(filter);
  expect(filter.value).toBe("clock");
  // A file it finds opens under it, and one it doesn't clears it.
  rerender(pane({ onShown, open: { id: "1", path: "src/clock.ts" } }));
  await preview();
  expect(filter.value).toBe("clock");
  rerender(pane({ onShown, open: { id: "2", path: "README.md" } }));
  await waitFor(() => expect(filter.value).toBe(""));
  expect(await screen.findByRole("treeitem", { name: "guide.md" })).toBeTruthy();
  expect(onShown).toHaveBeenCalledOnce();
});

it("hands over a mention, and says so", async () => {
  const onMention = vi.fn();
  const drafts = useDraftStore.getState();
  render(pane({ open: { id: "1", path: "src/retry.ts" }, onMention }));
  const shown = await preview();
  fireEvent.click(within(shown).getByRole("button", { name: "Mention in message" }));
  expect(onMention).toHaveBeenCalledWith("@src/retry.ts");
  expect(within(shown).getByText("Added")).toBeTruthy();
  expect(useDraftStore.getState()).toBe(drafts);

  act(() => useFilesStore.getState().select(FLAKY, `${ROOT}/docs/two words.md`));
  fireEvent.click(within(await preview()).getByRole("button", { name: "Mention in message" }));
  expect(onMention).toHaveBeenLastCalledWith('@"docs/two words.md"');
});

it("finds files by name past the folders that are open", async () => {
  render(pane());
  await screen.findByRole("treeitem", { name: "src" });
  typed("clock");
  const found = await screen.findByRole("treeitem", { name: "src/clock.ts" });
  await waitFor(() => expect(found.tabIndex).toBe(0));
  fireEvent.click(found);
  expect(within(await preview()).getByText("src/clock.ts")).toBeTruthy();
  typed("nowhere");
  expect(await screen.findByText("No file names match “nowhere”")).toBeTruthy();
});

it("shows, opens and searches each repository of a thread in several", async () => {
  const onMention = vi.fn();
  render(pane({ threadId: SPANNING, open: { id: "1", path: "acme/web/src/clock.ts" }, onMention }));
  const roots = await screen.findAllByTestId("files-root");
  expect(roots.map((root) => root.dataset["root"])).toEqual(["api", "web"]);
  expect(screen.queryByTestId("files-root-pr")).toBeNull();
  const shown = await preview();
  expect(useFilesStore.getState().byThread[SPANNING]?.selected).toBe(`${WEB}/src/clock.ts`);
  fireEvent.click(within(shown).getByRole("button", { name: "Mention in message" }));
  expect(onMention).toHaveBeenCalledWith(`@${WEB}/src/clock.ts`);

  typed("?const sleep");
  const list = await screen.findByRole("list", { name: "Search results" });
  expect(
    within(list)
      .getAllByRole("button")
      .map((each) => each.textContent?.split(":")[0]),
  ).toEqual(["api/src/clock.ts", "web/src/clock.ts"]);
});

it("says why the files can't be read, and leaves trying again to the page", async () => {
  const refused = new InvalidState({ message: "This thread's files are on box, which is away" });
  vi.spyOn(api, "fsList").mockRejectedValue(refused);
  const onAgain = vi.fn();
  render(pane({ onAgain }));
  expect(await screen.findByText(refused.message)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(onAgain).toHaveBeenCalledOnce();
});

it("says that a thread can't be opened, and asks again", async () => {
  vi.spyOn(api, "threadSummary").mockRejectedValueOnce(new Error("That thread isn't there."));
  render(pane());
  expect(await screen.findByText("That thread isn't there.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("treeitem", { name: "src" })).toBeTruthy();
});

it("reads again once a lost connection is back", async () => {
  let state: ConnectionState = { status: "open" };
  const told = new Set<() => void>();
  const turned = (next: ConnectionState) =>
    act(() => {
      state = next;
      for (const tell of told) tell();
    });
  const connected: ConnectionMonitor = {
    get: () => state,
    subscribe: (tell) => {
      told.add(tell);
      return () => void told.delete(tell);
    },
    retryNow: () => {},
  };
  Object.defineProperty(api, "connection", { value: connected });
  const listed = vi.spyOn(api, "fsList");
  render(pane());
  await screen.findByRole("treeitem", { name: "src" });
  const before = listed.mock.calls.length;
  turned({ status: "reconnecting", attempt: 1, retryAt: Date.now() + 1_000 });
  expect(screen.getByText("Reconnecting…")).toBeTruthy();
  expect(listed).toHaveBeenCalledTimes(before);
  turned({ status: "open" });
  await waitFor(() => expect(listed.mock.calls.length).toBeGreaterThan(before));
  expect(listed).toHaveBeenLastCalledWith(ROOT, { threadId: FLAKY, showHidden: false });
});
