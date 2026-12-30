import {
  applySettingsPatch,
  DEFAULT_SETTINGS,
  FsError,
  type Settings,
  VoiceSettings,
} from "@gram/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { shellSpeechModels } from "@/api/speech/bridge";
import type { Api } from "@/api/types";
import { type BindingOverrides, overlayDeviceBindings } from "@/keyboard/bindings-store";

/** Where a person's voice settings and words are kept with `voice: "device"`. */
export const DEVICE_VOICE_KEY = "gram.voice";
/** Where their dictation key is kept then, when they changed it. */
export const DEVICE_DICTATE_KEY = "gram.voice.key";
const DICTATE = "composer.dictate";
const KEY_REFUSED =
  "The app kept the key it had. Choose one you use for nothing else, such as Right ⌥ or F5, and say yes when the app asks.";

const Stored = Schema.fromJsonString(VoiceSettings);
const decode = Schema.decodeUnknownOption(Stored);
const encode = Schema.encodeSync(Stored);
const StoredKeys = Schema.fromJsonString(
  Schema.NullOr(Schema.String.check(Schema.isMaxLength(64))),
);
const decodeKeys = Schema.decodeUnknownOption(StoredKeys);

type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const ownKeys = (storage: Kept) => (): BindingOverrides => {
  const keys = Option.getOrUndefined(decodeKeys(storage.getItem(DEVICE_DICTATE_KEY)));
  return keys === undefined ? {} : { [DICTATE]: keys };
};

/**
 * The API with the `voice` settings and dictation's key kept in this browser: the server's are
 * neither read nor written, so on a server several people share nobody sees another's words or
 * changes their microphone settings, and what dictation spells for a person never leaves their
 * computer. A page that shows dictation without the app has the same ones (`voiceOnDevice`).
 */
export const keepVoiceOnDevice = (api: Api, storage: Kept = globalThis.localStorage): Api => {
  let server: Settings | undefined;
  overlayDeviceBindings(ownKeys(storage));
  const withOwnVoice = (settings: Settings): Settings => {
    const { voice: _servers, ...rest } = settings;
    const voice = Option.getOrUndefined(decode(storage.getItem(DEVICE_VOICE_KEY)));
    return voice === undefined ? rest : { ...rest, voice };
  };
  const getSettings: Api["getSettings"] = async () => {
    server = await api.getSettings();
    return withOwnVoice(server);
  };
  const updateSettings: Api["updateSettings"] = async (patch) => {
    const { voice, ...shared } = patch;
    if (Object.keys(shared).length > 0) server = await api.updateSettings(shared);
    server ??= await api.getSettings();
    if (voice === undefined) return withOwnVoice(server);
    const next = applySettingsPatch(withOwnVoice(server), { voice });
    storage.setItem(DEVICE_VOICE_KEY, encode(next.voice ?? {}));
    return withOwnVoice(server);
  };
  const setKeybindings: Api["setKeybindings"] = async (bindings) => {
    const { [DICTATE]: dictate, ...shared } = bindings;
    if (dictate !== null && dictate !== ownKeys(storage)()[DICTATE]) {
      const taken = await globalThis.window?.gramHostedSite?.speech?.useKey?.(dictate ?? null);
      if (taken === false) throw new Error(KEY_REFUSED);
    }
    if (dictate === undefined) storage.removeItem(DEVICE_DICTATE_KEY);
    else storage.setItem(DEVICE_DICTATE_KEY, JSON.stringify(dictate));
    return api.setKeybindings(shared);
  };
  const own = new Map<PropertyKey, unknown>([
    ["getSettings", getSettings],
    ["updateSettings", updateSettings],
    ["setKeybindings", setKeybindings],
  ]);
  return new Proxy(api, {
    get(target, key) {
      if (own.has(key)) return own.get(key);
      // oxlint-disable-next-line anti-slop/no-reflect-get -- a Proxy trap forwards through Reflect
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(target);
      own.set(key, bound);
      return bound;
    },
  });
};

const noKeys = async () => ({ path: "", bindings: {}, problems: [] });

/**
 * What dictation and its settings page ask of the API, with no server behind it: the person's
 * settings and key from this browser, the models from the app that shows the page, and no project's
 * names. For a page that shows them without the app.
 */
export const voiceOnDevice = (storage: Kept = globalThis.localStorage): Api => {
  const alone: Partial<Api> = {
    ...shellSpeechModels(),
    getSettings: async () => DEFAULT_SETTINGS,
    updateSettings: async () => DEFAULT_SETTINGS,
    getKeybindings: noKeys,
    setKeybindings: noKeys,
    projectVocabulary: async () => {
      throw new FsError({ path: "", message: "No thread is open here." });
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- dictation and its settings page call no other part of the API
  return keepVoiceOnDevice(alone as Api, storage);
};
