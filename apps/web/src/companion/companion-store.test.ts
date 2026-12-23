// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";

import { readBackdrop, useCompanion } from "./companion-store";

describe("readBackdrop", () => {
  it("holds a picked opacity to the range and whole percents", () => {
    expect(readBackdrop(0.555)).toBe(0.56);
    expect(readBackdrop(0.05)).toBe(0.4);
    expect(readBackdrop(4)).toBe(1);
  });

  it("treats anything but a number as no choice", () => {
    expect(readBackdrop(undefined)).toBeUndefined();
    expect(readBackdrop("0.5")).toBeUndefined();
    expect(readBackdrop(Number.NaN)).toBeUndefined();
  });
});

describe("customize", () => {
  beforeEach(() => {
    useCompanion.setState({ open: false, customizing: false, sheet: undefined, sizes: {} });
  });

  it("is never open at the same time as the dropdown", () => {
    const companion = useCompanion.getState();
    companion.setOpen(true);
    companion.setCustomizing(true);
    expect(useCompanion.getState()).toMatchObject({ open: false, customizing: true });
    companion.setOpen(true);
    expect(useCompanion.getState()).toMatchObject({ open: true, customizing: false });
  });

  it("keeps the picked opacity across a restart, held to the range", async () => {
    useCompanion.getState().setBackdrop(0.42);
    const saved = JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
      state: Record<string, unknown>;
      version: number;
    };
    expect(saved.state["backdrop"]).toBe(0.42);
    localStorage.setItem(
      "gram.companion",
      JSON.stringify({ ...saved, state: { ...saved.state, backdrop: 7 } }),
    );
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState().backdrop).toBe(1);
  });

  it("puts every sized surface back to fitting its content", () => {
    const companion = useCompanion.getState();
    companion.setSize("chat", { width: 400, height: 300 });
    companion.setSize("sheet", { width: 500, height: 400 });
    companion.resetSizes();
    expect(useCompanion.getState().sizes).toEqual({});
  });
});

describe("switching workspace", () => {
  it("follows every workspace by default, and back to all after picking one", () => {
    expect(useCompanion.getInitialState().all).toBe(true);
    useCompanion.getState().setWorkspace("ws-a");
    expect(useCompanion.getState().all).toBe(false);
    useCompanion.getState().setAll();
    expect(useCompanion.getState()).toMatchObject({ all: true, workspaceId: "ws-a" });
  });

  it("talks to the picked workspace from now on, closes a sheet of the old one, and keeps it", () => {
    useCompanion.setState({
      workspaceId: "ws-a",
      sheet: { kind: "task", threadId: "t-1" as never, title: "A task" },
    });
    useCompanion.getState().setWorkspace("ws-b");
    expect(useCompanion.getState()).toMatchObject({ workspaceId: "ws-b", sheet: undefined });
    const saved = JSON.parse(localStorage.getItem("gram.companion") ?? "{}") as {
      state: Record<string, unknown>;
    };
    expect(saved.state["workspaceId"]).toBe("ws-b");
  });
});

describe("focus", () => {
  beforeEach(() => {
    useCompanion.setState({ focuses: [], focus: undefined, all: true });
  });

  it("turns only to a focus it has, and a workspace pick turns it back", () => {
    const companion = useCompanion.getState();
    companion.setFocus("src");
    expect(useCompanion.getState().focus).toBeUndefined();
    companion.saveFocus({ id: "src", name: "Source", server: "src" });
    companion.setFocus("src");
    expect(useCompanion.getState().focus).toBe("src");
    companion.setAll();
    expect(useCompanion.getState().focus).toBeUndefined();
    companion.setFocus("src");
    companion.removeFocus("src");
    expect(useCompanion.getState()).toMatchObject({ focuses: [], focus: undefined });
  });

  it("keeps the focuses and the one turned to across a restart", async () => {
    const companion = useCompanion.getState();
    companion.saveFocus({ id: "src", name: "Source", server: "src" });
    companion.saveFocus({ id: "src", name: "Source", server: "src", threadId: "t-1" as never });
    companion.setFocus("src");
    const saved = localStorage.getItem("gram.companion") ?? "{}";
    useCompanion.setState({ focuses: [], focus: undefined });
    const stored = JSON.parse(saved) as { state: Record<string, unknown> };
    stored.state["focuses"] = [...(stored.state["focuses"] as unknown[]), { server: "bad name" }];
    localStorage.setItem("gram.companion", JSON.stringify(stored));
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState()).toMatchObject({
      focuses: [{ id: "src", name: "Source", server: "src", threadId: "t-1" }],
      focus: "src",
    });
  });
});

const stored = (version: number, skin: string) =>
  localStorage.setItem("gram.companion", JSON.stringify({ version, state: { skin } }));

describe("the worn skin across versions", () => {
  it("moves the old default to Astra and keeps any other pick", async () => {
    stored(1, "pebble");
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState().skin).toBe("gram-astra");
    stored(2, "mote");
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState().skin).toBe("mote");
    stored(1, "sprout");
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState().skin).toBe("sprout");
    stored(2, "pebble");
    await useCompanion.persist.rehydrate();
    expect(useCompanion.getState().skin).toBe("pebble");
  });
});
