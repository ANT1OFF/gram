import { DEFAULT_SETTINGS, type Settings, type SettingsPatch } from "@gram/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Api } from "@/api/types";
import {
  type BindingOverrides,
  overlayDeviceBindings,
  useBindingsStore,
} from "@/keyboard/bindings-store";

import {
  DEVICE_DICTATE_KEY,
  DEVICE_VOICE_KEY,
  keepVoiceOnDevice,
  voiceOnDevice,
} from "./device-voice";

afterEach(() => overlayDeviceBindings(undefined));

const setup = (voice?: Settings["voice"]) => {
  const patches: SettingsPatch[] = [];
  const saved: BindingOverrides[] = [];
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    ...(voice === undefined ? {} : { voice }),
  };
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const server = {
    getSettings: async () => settings,
    updateSettings: async (patch: SettingsPatch) => {
      patches.push(patch);
      return settings;
    },
    setKeybindings: async (bindings: BindingOverrides) => {
      saved.push(bindings);
      return { path: "", bindings: { ...bindings, "composer.dictate": "f1" }, problems: [] };
    },
    rename: () => "server",
  } as unknown as Api;
  return {
    api: keepVoiceOnDevice(server, storage),
    again: () => keepVoiceOnDevice(server, storage),
    patches,
    saved,
    storage,
    kept,
  };
};

const store = () => useBindingsStore.getState();

describe("voice settings kept on the device", () => {
  it("never reads the server's, whose words may be another person's", async () => {
    const { api } = setup({ enabled: false, vocabulary: [{ term: "Theirs" }] });
    expect((await api.getSettings()).voice).toBeUndefined();
    expect((await api.updateSettings({ sidebar: { width: 300 } })).voice).toBeUndefined();
  });

  it("keeps a change here, sends the server none of it, and reads it back after a reload", async () => {
    const { api, again, patches } = setup();
    const words = [{ term: "Parakeet", soundsLike: ["para keet"] }];
    await api.updateSettings({ voice: { vocabulary: words } });
    const settings = await api.updateSettings({ voice: { mode: "live" } });
    expect(settings.voice).toEqual({ vocabulary: words, mode: "live" });
    expect(patches).toEqual([]);
    expect((await again().getSettings()).voice).toEqual({ vocabulary: words, mode: "live" });
  });

  it("splits a change to both, and clears a field set to null", async () => {
    const { api, patches } = setup();
    await api.updateSettings({ voice: { mode: "live", sounds: false } });
    const settings = await api.updateSettings({ voice: { mode: null }, sidebar: { width: 300 } });
    expect(settings.voice).toEqual({ sounds: false });
    expect(patches).toEqual([{ sidebar: { width: 300 } }]);
  });

  it("falls back to the defaults on something stored that isn't voice settings", async () => {
    const { api, kept } = setup();
    for (const broken of ["{", '{"mode":"shout"}', "null"]) {
      kept.set(DEVICE_VOICE_KEY, broken);
      expect((await api.getSettings()).voice).toBeUndefined();
    }
  });

  it("keeps the key to talk here too, over the server's, and sends the server the others", async () => {
    const { api, saved, kept } = setup();
    store().apply(
      await api.setKeybindings({ "composer.dictate": "altleft", "sidebar.toggle": "mod+b" }),
    );
    expect(saved).toEqual([{ "sidebar.toggle": "mod+b" }]);
    expect(store().overrides).toEqual({ "composer.dictate": "altleft", "sidebar.toggle": "mod+b" });
    store().apply(await api.setKeybindings({ "composer.dictate": null }));
    expect(store().overrides["composer.dictate"]).toBeNull();
    store().apply(await api.setKeybindings({}));
    expect(kept.has(DEVICE_DICTATE_KEY)).toBe(false);
  });

  it("tells the app of a new key first, and keeps none that it doesn't take", async () => {
    const { api, kept, saved } = setup();
    const told: unknown[] = [];
    let takes = true;
    const useKey = async (keys: string | null) => {
      told.push(keys);
      return takes;
    };
    vi.stubGlobal("window", { gramHostedSite: { speech: { useKey } } });
    await api.setKeybindings({ "composer.dictate": "f13" });
    await api.setKeybindings({ "composer.dictate": "f13", "sidebar.toggle": "mod+b" });
    expect(told).toEqual(["f13"]);
    takes = false;
    await expect(api.setKeybindings({ "composer.dictate": "space" })).rejects.toThrow("Right ⌥");
    expect(kept.get(DEVICE_DICTATE_KEY)).toBe('"f13"');
    expect(saved).toHaveLength(2);
    takes = true;
    await api.setKeybindings({});
    expect(told.at(-1)).toBeNull();
    vi.unstubAllGlobals();
  });

  it("has the same settings on a page with no server behind it", async () => {
    const { api, storage } = setup();
    await api.updateSettings({ voice: { mode: "live" } });
    const alone = voiceOnDevice(storage);
    expect((await alone.getSettings()).voice).toEqual({ mode: "live" });
    await alone.updateSettings({ voice: { sounds: false } });
    expect((await api.getSettings()).voice).toEqual({ mode: "live", sounds: false });
  });

  it("calls an API that is a class on itself, and gives each call the same function", async () => {
    class Server {
      #feed = "feed";
      async getSettings() {
        return DEFAULT_SETTINGS;
      }
      events() {
        return this.#feed;
      }
    }
    const api = keepVoiceOnDevice(new Server() as unknown as Api, setup().storage) as unknown as {
      events: () => string;
    };
    expect(api.events()).toBe("feed");
    expect(api.events).toBe(api.events);
  });

  it("leaves every other call to the server's API", () => {
    expect((setup().api as unknown as { rename: () => string }).rename()).toBe("server");
  });
});
