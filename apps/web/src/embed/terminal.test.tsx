// @vitest-environment happy-dom
/* oxlint-disable anti-slop/no-module-mocking -- happy-dom has neither a socket nor ghostty's wasm terminal */
import { TerminalId, type ThreadId } from "@gram/contracts";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { createMockApi } from "@/api/mock";
import { resetTerminals, useTerminalsStore } from "@/panels/terminal/terminals-store";

import { ThreadTerminal } from "./terminal";

const THREAD = "t-flaky" as ThreadId;
const rpc = vi.hoisted(() => ({ createRpcApi: vi.fn() }));
vi.mock("@/api/rpc", () => rpc);
const emulator = vi.hoisted(() => ({ focus: vi.fn(), setVisible: vi.fn() }));
vi.mock("@/panels/terminal/ghostty-loader", () => ({
  createTerminal: async () =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === "then"
            ? undefined
            : name === "focus" || name === "setVisible"
              ? emulator[name]
              : () => "",
      },
    ),
}));

const connection = () => {
  const api = createMockApi({ speed: 0, autoplay: false });
  const close = vi.fn();
  return { api: Object.assign(api, { close }), close };
};
const shown = (threadId = THREAD) =>
  render(<ThreadTerminal threadId={threadId} server={{ base: "/cells/acme/" }} />);

afterEach(() => {
  cleanup();
  resetTerminals();
  rpc.createRpcApi.mockReset();
  emulator.focus.mockReset();
  emulator.setVisible.mockReset();
});

it("opens the thread's terminal on a connection of its own, which closes with it", async () => {
  const { api, close } = connection();
  rpc.createRpcApi.mockResolvedValue(api);
  const { unmount } = shown();
  expect(await screen.findByRole("tab", { name: "Terminal 1" })).toBeTruthy();
  expect(rpc.createRpcApi.mock.calls[0]?.[0]).toMatch(/^wss?:\/\/[^/]+\/cells\/acme\/ws$/);
  expect(close).not.toHaveBeenCalled();
  unmount();
  expect(close).toHaveBeenCalledOnce();
  expect(useTerminalsStore.getState().byThread[THREAD]).toBeUndefined();
  expect((await api.terminalList(THREAD)).filter(({ alive }) => alive)).toHaveLength(1);
});

it("finds the shell that was left running", async () => {
  const { api } = connection();
  rpc.createRpcApi.mockResolvedValue(api);
  const opened = vi.spyOn(api, "terminalOpen");
  shown().unmount();
  const first = shown();
  await screen.findByRole("tab", { name: "Terminal 1" });
  first.unmount();
  shown();
  await screen.findByRole("tab", { name: "Terminal 1" });
  expect(opened).toHaveBeenCalledOnce();
});

it("lists the server's shells, not the tabs an earlier page left", async () => {
  const { api } = connection();
  rpc.createRpcApi.mockResolvedValue(api);
  const left = TerminalId.make("term-ended");
  useTerminalsStore.setState({ byThread: { [THREAD]: { ids: [left], active: left, shells: {} } } });
  shown();
  await screen.findByRole("tab", { name: "Terminal 1" });
  await waitFor(() =>
    expect(useTerminalsStore.getState().byThread[THREAD]?.ids).not.toContain(left),
  );
  expect((await api.terminalList(THREAD)).map(({ terminalId }) => terminalId)).toEqual(
    useTerminalsStore.getState().byThread[THREAD]?.ids,
  );
});

it("says why it could not connect, and tries again", async () => {
  rpc.createRpcApi.mockRejectedValueOnce(new Error("The workspace did not answer."));
  rpc.createRpcApi.mockResolvedValue(connection().api);
  shown();
  expect(await screen.findByText("The workspace did not answer.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Terminal 1" })).toBeTruthy());
});

const openedWithFocusOn = async (name?: string) => {
  rpc.createRpcApi.mockResolvedValue(connection().api);
  render(
    <>
      <textarea aria-label="Message" />
      <button type="button" aria-expanded="true">
        Terminal and ports
      </button>
      <button type="button">Elsewhere</button>
      <section>
        <button type="button">Close</button>
        <ThreadTerminal threadId={THREAD} server={{ base: "/cells/acme/" }} />
      </section>
    </>,
  );
  if (name !== undefined)
    (screen.queryByLabelText(name) ?? screen.getByRole("button", { name })).focus();
  await screen.findByRole("tab", { name: "Terminal 1" });
  await waitFor(() => expect(emulator.setVisible).toHaveBeenCalled());
};

it.each(["Message", "Elsewhere"])("leaves the keys with %s as it opens", async (name) => {
  await openedWithFocusOn(name);
  expect(emulator.focus).not.toHaveBeenCalled();
});

it.each([undefined, "Terminal and ports", "Close"])(
  "takes the keys as it opens from the page or its own controls (%s)",
  async (name) => {
    await openedWithFocusOn(name);
    expect(emulator.focus).toHaveBeenCalled();
  },
);
