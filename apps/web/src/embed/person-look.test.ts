import { describe, expect, it, vi } from "vitest";

import { createThemeStore } from "@/theme/store";

import { personLook } from "./person-look";

const store = () => {
  const kept = new Map<string, string>();
  return createThemeStore({
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
    removeItem: (key) => void kept.delete(key),
  });
};

describe("a person's look, for an embedding app that keeps it", () => {
  it("applies a look and leaves the rest of the person's theme alone", () => {
    const theme = store();
    theme.getState().setTheme({ density: "compact", mode: "light" });
    personLook(theme).set({ mode: "system", palette: "ocean" });
    expect(theme.getState()).toMatchObject({
      density: "compact",
      mode: "system",
      palette: "ocean",
    });
  });

  it("tells of what the person picks, not of what the app set or of other settings", () => {
    const theme = store();
    const look = personLook(theme);
    const heard = vi.fn();
    const stop = look.onChange(heard);
    look.set({ mode: "light", palette: "forest" });
    theme.getState().setTheme({ density: "compact" });
    expect(heard).not.toHaveBeenCalled();
    theme.getState().setTheme({ palette: "rose" });
    expect(heard).toHaveBeenCalledExactlyOnceWith({ mode: "light", palette: "rose" });
    stop();
    theme.getState().setTheme({ mode: "dark" });
    expect(heard).toHaveBeenCalledOnce();
  });

  it("names no palette the person made, and keeps theirs when given one it does not know", () => {
    const theme = store();
    theme.getState().setTheme({ mode: "dark", palette: "my-own" });
    const look = personLook(theme);
    expect(look.get()).toEqual({ mode: "dark" });
    look.set({ mode: "light", palette: "from-a-newer-gram" });
    expect(theme.getState()).toMatchObject({ mode: "light", palette: "my-own" });
  });
});
