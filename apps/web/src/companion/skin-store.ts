import { decodeCompanionSkin } from "@gram/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { BUILT_IN_SKINS, DEFAULT_SKIN_ID, ASTRA, type CompanionSkin } from "./companion-skin";
import { setupStorage } from "./companion-setup-storage";
import { useCompanion } from "./companion-store";
import { importSkinValue } from "./skin-import";

/** Whether this build draws Rive skins and imports `.riv` files. Off unless built with it. */
export const riveSkinsOn = (): boolean => import.meta.env.VITE_COMPANION_RIVE === "1";

/** The skins the person made or imported, and an embedding app's. Which one is worn is `useCompanion().skin`. */
export interface CompanionSkinsState {
  /** Skins the person made or imported, already through the import checks. */
  readonly own: readonly CompanionSkin[];
  /** An embedding app's skins (`shell.companionSkins`), checked at mount. Not kept. */
  readonly hosted: readonly CompanionSkin[];
  /** An embedding app's default skin (`defaults.companion`). Not kept. */
  readonly hostDefault: string | undefined;
  /** Keeps `skin` among the person's own, replacing one with its id, and wears it. */
  save(skin: CompanionSkin): void;
  remove(id: string): void;
}

const readOwn = (stored: unknown): CompanionSkin[] =>
  Array.isArray(stored)
    ? stored.flatMap((value) => {
        const decoded = decodeCompanionSkin(value);
        return decoded.ok && !BUILT_IN_SKINS.some((s) => s.id === decoded.skin.id)
          ? [decoded.skin]
          : [];
      })
    : [];

/** The person's own companion skins, kept across launches. */
export const useCompanionSkins = create<CompanionSkinsState>()(
  persist(
    (set) => ({
      own: [],
      hosted: [],
      hostDefault: undefined,
      save: (skin) => {
        set((s) => ({ own: [...s.own.filter((o) => o.id !== skin.id), skin] }));
        useCompanion.getState().setSkin(skin.id);
      },
      remove: (id) => {
        set((s) => ({ own: s.own.filter((o) => o.id !== id) }));
        if (useCompanion.getState().skin === id) useCompanion.getState().setSkin(DEFAULT_SKIN_ID);
      },
    }),
    {
      name: "gram.companion-skins",
      version: 2,
      storage: setupStorage(),
      partialize: ({ own }) => ({ own }),
      migrate: (stored, version) => {
        const { chosen, own } = (stored ?? {}) as { chosen?: unknown; own?: unknown };
        if (
          version < 2 &&
          typeof chosen === "string" &&
          useCompanion.getState().skin === DEFAULT_SKIN_ID
        )
          useCompanion.getState().setSkin(chosen);
        return { own };
      },
      merge: (stored, current) => {
        const { own } = (stored ?? {}) as { own?: unknown };
        return { ...current, own: readOwn(own) };
      },
    },
  ),
);

/** Every skin on offer: Gram's, then the embedding app's, then the person's own. */
export const allSkins = (
  s: Pick<CompanionSkinsState, "own" | "hosted">,
): readonly CompanionSkin[] => [...BUILT_IN_SKINS, ...s.hosted, ...s.own];

/** The skin the companion draws: the one worn, else the embedder's default, else Astra. */
export const currentSkin = (
  s: Pick<CompanionSkinsState, "own" | "hosted" | "hostDefault">,
  worn: string,
): CompanionSkin => {
  const all = allSkins(s);
  return (
    all.find((skin) => skin.id === worn) ?? all.find((skin) => skin.id === s.hostDefault) ?? ASTRA
  );
};

/** The skin the companion draws now. */
export const useCurrentSkin = (): CompanionSkin => {
  const worn = useCompanion((s) => s.skin);
  const own = useCompanionSkins((s) => s.own);
  const hosted = useCompanionSkins((s) => s.hosted);
  const hostDefault = useCompanionSkins((s) => s.hostDefault);
  return currentSkin({ own, hosted, hostDefault }, worn);
};

/** The skin called `id`, when Gram ships it or an embedder brought it. */
export const useSkinCalled = (id: string | undefined): CompanionSkin | undefined => {
  const hosted = useCompanionSkins((s) => s.hosted);
  return id === undefined
    ? undefined
    : [...BUILT_IN_SKINS, ...hosted].find((skin) => skin.id === id);
};

/** The ids no new skin may take: Gram's and an embedder's. */
export const reservedSkinIds = (): ReadonlySet<string> =>
  new Set([...BUILT_IN_SKINS, ...useCompanionSkins.getState().hosted].map((skin) => skin.id));

const onStorage = (event: StorageEvent) => {
  if (event.key === "gram.companion-skins") void useCompanionSkins.persist.rehydrate();
};

/** Another window saved a skin: take it, so the companion window draws a look made in full Gram. */
export function followStoredSkins(): () => void {
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * Takes an embedding app's skins and default at mount. Each goes through the same checks as an
 * import; one that fails is left out with a console note naming why, and the rest still apply.
 * A person who has not worn a skin yet starts in the embedder's default.
 */
export function installHostedSkins(
  skins: readonly unknown[] | undefined,
  fallback: string | undefined,
): void {
  const taken = new Set(BUILT_IN_SKINS.map((s) => s.id));
  const hosted: CompanionSkin[] = [];
  for (const value of skins ?? []) {
    const report = importSkinValue(value, { rive: riveSkinsOn(), taken });
    if (report.skin === undefined) {
      console.warn("gram: a companion skin was left out:", report.problems.join(" "));
      continue;
    }
    taken.add(report.skin.id);
    hosted.push(report.skin);
  }
  useCompanionSkins.setState({ hosted, hostDefault: fallback });
  if (fallback !== undefined && !hasWornSkin()) useCompanion.getState().setSkin(fallback);
}

const hasWornSkin = (): boolean => {
  try {
    const stored: unknown = JSON.parse(globalThis.localStorage.getItem("gram.companion") ?? "null");
    if (stored === null || typeof stored !== "object" || !("state" in stored)) return false;
    const { state } = stored;
    return (
      state !== null &&
      typeof state === "object" &&
      "skin" in state &&
      typeof state.skin === "string"
    );
  } catch {
    return false;
  }
};
