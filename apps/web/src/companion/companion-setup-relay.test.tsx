// @vitest-environment happy-dom
import type { CompanionSetupEntry } from "@gram/contracts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { heldKeys, useGlobalKeysTaken } from "./companion-global-keys";
import {
  useCompanionDesktopSetup,
  useCompanionSetupReady,
  useCompanionSetupRelay,
} from "./companion-setup-relay";
import { DEFAULT_GLOBAL_KEYS, useCompanion } from "./companion-store";

const bridge = (isWindow: boolean, latest: readonly CompanionSetupEntry[] = []) => {
  let deliver: ((entry: CompanionSetupEntry) => void) | undefined;
  const shareSetup = vi.fn();
  Object.assign(window, {
    gram: {
      companion: {
        isWindow,
        shareSetup,
        onSetup: (callback: (entry: CompanionSetupEntry) => void) => {
          deliver = callback;
          return () => undefined;
        },
        latestSetup: () => Promise.resolve(latest),
      },
    },
  });
  return { shareSetup, deliver: (entry: CompanionSetupEntry) => deliver?.(entry) };
};

const kept = (skin: string) =>
  JSON.stringify({ state: { ...useCompanion.getState(), skin }, version: 2 });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "gram");
  localStorage.clear();
});

describe("the companion's setup across the desktop app's windows", () => {
  it("wears what the app's window chose, and hands on what Customize changes", async () => {
    const { shareSetup, deliver } = bridge(true);
    renderHook(() => useCompanionSetupRelay());
    await act(async () => deliver({ key: "gram.companion", value: kept("sprout") }));
    expect(useCompanion.getState().skin).toBe("sprout");
    expect(shareSetup).not.toHaveBeenCalled();

    act(() => useCompanion.getState().setSkin("beacon"));
    expect(shareSetup).toHaveBeenCalledWith(
      expect.objectContaining({ key: "gram.companion", value: expect.stringContaining("beacon") }),
    );
  });

  it("from the app's window, hands on its own setup when the shell carried none yet", async () => {
    localStorage.setItem("gram.companion", kept("gram"));
    const { shareSetup } = bridge(false);
    renderHook(() => useCompanionSetupRelay());
    await vi.waitFor(() =>
      expect(shareSetup).toHaveBeenCalledWith({ key: "gram.companion", value: kept("gram") }),
    );
  });
});

const deferred = <T,>() => {
  const settle: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((done) => {
    settle.resolve = done;
  });
  return { promise, resolve: (value: T) => settle.resolve?.(value) };
};

const windowBridge = (opts: {
  isWindow: boolean;
  latest: Promise<readonly CompanionSetupEntry[]>;
  failed?: readonly ("summon" | "talk")[];
}) => {
  let deliver: ((entry: CompanionSetupEntry) => void) | undefined;
  const setGlobalKeys = vi.fn((_keys: unknown) =>
    Promise.resolve({ kind: "registered" as const, failed: opts.failed ?? [] }),
  );
  Object.assign(window, {
    gram: {
      companion: {
        isWindow: opts.isWindow,
        shareSetup: vi.fn(),
        setGlobalKeys,
        onSetup: (callback: (entry: CompanionSetupEntry) => void) => {
          deliver = callback;
          return () => undefined;
        },
        latestSetup: () => opts.latest,
      },
    },
  });
  return { setGlobalKeys, deliver: (entry: CompanionSetupEntry) => deliver?.(entry) };
};

const setup = (change: { summon?: string; talk?: string; pings?: boolean; workspaceId?: string }) =>
  JSON.stringify({
    state: {
      ...useCompanion.getState(),
      globalKeys: {
        summon: change.summon ?? DEFAULT_GLOBAL_KEYS.summon,
        talk: change.talk ?? DEFAULT_GLOBAL_KEYS.talk,
      },
      ...(change.pings === undefined ? {} : { pings: change.pings }),
      ...(change.workspaceId === undefined ? {} : { workspaceId: change.workspaceId }),
    },
    version: 2,
  });

describe("the companion's window holds keys only with the setup the person chose", () => {
  afterEach(() => {
    useCompanionSetupReady.setState({ ready: true });
    useGlobalKeysTaken.setState({ taken: [] });
    useCompanion.setState({ globalKeys: DEFAULT_GLOBAL_KEYS, pings: true, workspaceId: undefined });
  });

  it("waits for the shell's setup, then holds the keys it carried, not its own stale ones", async () => {
    useCompanionSetupReady.setState({ ready: false });
    const latest = deferred<readonly CompanionSetupEntry[]>();
    const { setGlobalKeys } = windowBridge({ isWindow: true, latest: latest.promise });
    renderHook(() => useCompanionDesktopSetup());
    await act(async () => undefined);
    expect(setGlobalKeys).not.toHaveBeenCalled();
    expect(useCompanionSetupReady.getState().ready).toBe(false);

    await act(async () =>
      latest.resolve([
        {
          key: "gram.companion",
          value: setup({ summon: "", pings: false, workspaceId: "ws-other" }),
        },
      ]),
    );
    await vi.waitFor(() => expect(setGlobalKeys).toHaveBeenCalledTimes(1));
    expect(setGlobalKeys).toHaveBeenCalledWith({ summon: undefined, talk: "Control+Alt+V" });
    expect(useCompanion.getState().pings).toBe(false);
    expect(useCompanion.getState().workspaceId).toBe("ws-other");
    expect(useCompanionSetupReady.getState().ready).toBe(true);
  });

  it("holds the keys again when the app's window changes them later", async () => {
    useCompanionSetupReady.setState({ ready: false });
    const { setGlobalKeys, deliver } = windowBridge({
      isWindow: true,
      latest: Promise.resolve([]),
    });
    renderHook(() => useCompanionDesktopSetup());
    await vi.waitFor(() => expect(setGlobalKeys).toHaveBeenCalledTimes(1));
    expect(setGlobalKeys).toHaveBeenLastCalledWith(DEFAULT_GLOBAL_KEYS);

    await act(async () =>
      deliver({ key: "gram.companion", value: setup({ talk: "Control+Alt+T" }) }),
    );
    await vi.waitFor(() => expect(setGlobalKeys).toHaveBeenCalledTimes(2));
    expect(setGlobalKeys).toHaveBeenLastCalledWith({
      summon: DEFAULT_GLOBAL_KEYS.summon,
      talk: "Control+Alt+T",
    });
  });

  it("says which keys another app holds", async () => {
    windowBridge({ isWindow: true, latest: Promise.resolve([]), failed: ["summon"] });
    renderHook(() => useCompanionDesktopSetup());
    await vi.waitFor(() => expect(useGlobalKeysTaken.getState().taken).toEqual(["summon"]));
  });

  it("goes on with its own setup when the shell carries none in time", async () => {
    vi.useFakeTimers();
    try {
      useCompanionSetupReady.setState({ ready: false });
      const { setGlobalKeys } = windowBridge({
        isWindow: true,
        latest: new Promise(() => undefined),
      });
      renderHook(() => useCompanionDesktopSetup());
      expect(setGlobalKeys).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(useCompanionSetupReady.getState().ready).toBe(true);
      expect(setGlobalKeys).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never holds keys from an app's window", async () => {
    const { setGlobalKeys } = windowBridge({ isWindow: false, latest: Promise.resolve([]) });
    renderHook(() => useCompanionDesktopSetup());
    await act(async () => undefined);
    expect(setGlobalKeys).not.toHaveBeenCalled();
  });

  it("holds one chord for one command", () => {
    expect(heldKeys({ summon: "Control+Alt+Space", talk: "Control+Alt+Space" })).toEqual({
      summon: "Control+Alt+Space",
      talk: undefined,
    });
    expect(heldKeys({ summon: undefined, talk: "Control+Alt+V" })).toEqual({
      summon: undefined,
      talk: "Control+Alt+V",
    });
  });
});
