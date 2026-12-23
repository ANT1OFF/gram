import type {
  CompanionGlobalKeys,
  DocId,
  MockCardData,
  QuestionChoice,
  ThreadId,
  WorkspaceId,
} from "@gram/contracts";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { readFocuses, type FocusSource } from "./companion-focus";
import { readHosted, type HostedPick } from "./companion-hosted";
import { DEFAULT_DOCK, readDock, type Dock } from "./companion-position";
import { setupStorage } from "./companion-setup-storage";
import { DEFAULT_SKIN_ID } from "./default-skin";

/** What the companion's sheet holds: a doc to read, a mock to look at and pick from, or a question's pictures. */
export type CompanionSheet =
  | {
      readonly kind: "doc";
      readonly workspaceId: WorkspaceId;
      readonly id: DocId;
      readonly title: string;
    }
  | {
      readonly kind: "mock";
      readonly threadId: ThreadId;
      readonly mock: MockCardData;
    }
  | { readonly kind: "decide"; readonly start?: string }
  | {
      readonly kind: "task";
      readonly threadId: ThreadId;
      readonly title: string;
      readonly workspace?: string;
    }
  | {
      readonly kind: "reply";
      readonly threadId: ThreadId;
      readonly messageId: string;
      readonly title: string;
      readonly workspace?: string;
    }
  | {
      readonly kind: "picture";
      readonly threadId: ThreadId;
      readonly title: string;
      readonly picture: Picture;
    }
  | {
      readonly kind: "choices";
      readonly threadId: ThreadId;
      readonly title: string;
      readonly askKey: string;
      readonly options: readonly QuestionChoice[];
    };

/** What the panel beside the chat can show: the agent's screen, its steps, a preview's page, a mock. */
export type SideTab = "screen" | "activity" | "preview" | "mock";

/** The panel beside the chat: what was put in it, which tab is up, and whether it is folded away. */
export interface CompanionSide {
  readonly tab: SideTab | undefined;
  /** Folded to its chip in the chat. Whatever it shows keeps running. */
  readonly minimised: boolean;
  readonly mock: { readonly threadId: ThreadId; readonly mock: MockCardData } | undefined;
  /** The thread whose preview page it shows. */
  readonly preview: ThreadId | undefined;
  /** The person asked to see what the agent is doing. */
  readonly activity: boolean;
}

/** A picture the agent showed: a drawing (`show_widget`), or an image a tool returned, by its path. */
export type Picture = { readonly svg: string } | { readonly path: string };

/**
 * The keys that reach the companion from any app, as Electron accelerators: Control+Option on
 * macOS, Control+Alt elsewhere, which few apps take.
 */
export const DEFAULT_GLOBAL_KEYS: CompanionGlobalKeys = {
  summon: "Control+Alt+Space",
  talk: "Control+Alt+V",
};

const OFF = "";

const readGlobalKey = (value: unknown, fallback: string | undefined): string | undefined =>
  value === OFF
    ? undefined
    : typeof value === "string" && /^[A-Za-z0-9+ ]{1,64}$/.test(value)
      ? value
      : fallback;

/** A surface the person sized by its free corner, in CSS pixels. */
export interface SurfaceSize {
  readonly width: number;
  readonly height: number;
}

/** The surfaces that keep a size: the chat, and the sheet the decision view shares. */
export type SizedSurface = "chat" | "sheet";

/** The glass's opacity the person can pick, as a fraction: faint enough to see through, up to solid. */
export const BACKDROP_RANGE = { min: 0.4, max: 1 } as const;

/** A stored or dragged opacity, held to the range and to whole percents; anything else is no choice. */
export const readBackdrop = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(Math.max(value, BACKDROP_RANGE.min), BACKDROP_RANGE.max) * 100) / 100
    : undefined;

const readSize = (value: unknown): SurfaceSize | undefined => {
  if (value === null || typeof value !== "object") return undefined;
  const { width, height } = value as { width?: unknown; height?: unknown };
  return typeof width === "number" && typeof height === "number" && width > 0 && height > 0
    ? { width: Math.round(width), height: Math.round(height) }
    : undefined;
};

export interface CompanionState {
  /** Companion mode is on: its icon and dropdown, over the app or in place of it. */
  readonly on: boolean;
  /**
   * In Gram's own page (not the desktop app's companion window): the companion takes the whole page
   * in place of the app. Off, the default, it floats over the app, which stays where it was and
   * keeps working underneath.
   */
  readonly dedicated: boolean;
  setDedicated(dedicated: boolean): void;
  /** The dropdown is open beside the icon. */
  readonly open: boolean;
  /** Where the icon rests, kept across launches. */
  readonly dock: Dock;
  /** The workspace whose orchestrator it talks to, as linked in its setup; absent picks one. */
  readonly workspaceId: string | undefined;
  /**
   * It follows every workspace's orchestrator at once (the default), not only `workspaceId`'s:
   * their asks, replies and ended work, each labelled with its workspace.
   */
  readonly all: boolean;
  /**
   * In "All workspaces": the workspace a typed message goes to, the one whose item was last opened
   * or last written to.
   */
  readonly sendTo: string | undefined;
  /**
   * The companion a hosted server keeps for the person, when that is the one this computer shows,
   * in place of a workspace's orchestrator or a focus.
   */
  readonly hosted: HostedPick | undefined;
  /** The skin it wears, by id: one Gram ships, an embedder's, or one the person made. */
  readonly skin: string;
  /** The connected sources the person set up to focus on, kept on this machine. */
  readonly focuses: readonly FocusSource[];
  /** The focus it is turned to now, by id; absent follows workspaces as before. */
  readonly focus: string | undefined;
  /** A desktop notification when something urgent comes: an ask, or work that failed. */
  readonly pings: boolean;
  /** The setup dialog is open in full Gram. */
  readonly setupOpen: boolean;
  /** The sheet grown out of the companion's corner, over its dropdown. */
  readonly sheet: CompanionSheet | undefined;
  /** Sizes set by dragging a surface's free corner; absent fits the content. */
  readonly sizes: Partial<Record<SizedSurface, SurfaceSize>>;
  /** The glass's opacity the person picked; absent keeps the skin's. */
  readonly backdrop: number | undefined;
  /** The icon, its glyphs and the chat's status marks move; off keeps them all still. */
  readonly animations: boolean;
  setAnimations(animations: boolean): void;
  /** The small Customize popover is open beside the icon, in place of the dropdown. */
  readonly customizing: boolean;
  /** The keys that summon it and talk to it from any app, where the desktop allows apps such keys. */
  readonly globalKeys: CompanionGlobalKeys;
  setGlobalKey(name: keyof CompanionGlobalKeys, accelerator: string | undefined): void;
  setBackdrop(backdrop: number | undefined): void;
  setCustomizing(customizing: boolean): void;
  /** Every sized surface goes back to fitting its content. */
  resetSizes(): void;
  /** Blocked or failed tasks the person put away, by their ending, so a new failure shows again. */
  readonly dismissed: readonly string[];
  dismiss(key: string): void;
  /** What the person has seen, by key: replies as `reply:<thread>:<message>`, activity as its state. */
  readonly seen: readonly string[];
  see(keys: readonly string[]): void;
  setSize(surface: SizedSurface, size: SurfaceSize | undefined): void;
  showSheet(sheet: CompanionSheet | undefined): void;
  /** The panel beside the chat. Not kept. */
  readonly side: CompanionSide;
  /** Brings the panel back on `tab`, with what it then shows when given. */
  showSide(tab: SideTab, put?: Partial<Pick<CompanionSide, "mock" | "preview" | "activity">>): void;
  minimiseSide(): void;
  /** The dropdown's input has focus and words in it: the avatar listens. Not kept. */
  readonly listening: boolean;
  set(on: boolean): void;
  toggle(): void;
  setOpen(open: boolean): void;
  setDock(dock: Dock): void;
  setSetupOpen(open: boolean): void;
  /** Wears the skin with this id; kept across launches and followed by every window. */
  setSkin(skin: string): void;
  /** Talks to `workspaceId`'s orchestrator from now on, kept across launches like the setup's link. */
  setWorkspace(workspaceId: string): void;
  /** Follows every workspace's orchestrator at once. */
  setAll(): void;
  /** Shows the companion a hosted server keeps, in place of an orchestrator. */
  setHosted(hosted: HostedPick): void;
  /** Turns to the focus with this id; `undefined` goes back to the workspaces. */
  setFocus(id: string | undefined): void;
  /** Adds the focus, or replaces the one with its id. */
  saveFocus(source: FocusSource): void;
  removeFocus(id: string): void;
  /** In "All workspaces": where a typed message goes from now on. */
  setSendTo(workspaceId: string): void;
  /** Saves the setup: which orchestrator, which skin, and whether it pings. */
  link(setup: { workspaceId: string; skin: string; pings: boolean }): void;
  /** Saves the setup for a hosted companion. */
  linkHosted(setup: { hosted: HostedPick; skin: string; pings: boolean }): void;
  setListening(listening: boolean): void;
}

const SEEN_KEPT = 300;

/**
 * Companion mode, kept across launches. Only the window changes: threads, workers and what a host
 * starts keep running behind it, and turning it off shows the same app as before.
 */
export const useCompanion = create<CompanionState>()(
  persist(
    (set) => ({
      on: false,
      dedicated: false,
      setDedicated: (dedicated) => set({ dedicated }),
      open: false,
      dock: DEFAULT_DOCK,
      workspaceId: undefined,
      all: true,
      sendTo: undefined,
      hosted: undefined,
      skin: DEFAULT_SKIN_ID,
      focuses: [],
      focus: undefined,
      pings: true,
      setupOpen: false,
      sheet: undefined,
      sizes: {},
      backdrop: undefined,
      animations: true,
      setAnimations: (animations) => set({ animations }),
      customizing: false,
      globalKeys: DEFAULT_GLOBAL_KEYS,
      setGlobalKey: (name, accelerator) =>
        set((s) => ({ globalKeys: { ...s.globalKeys, [name]: accelerator } })),
      dismissed: [],
      setBackdrop: (backdrop) => set({ backdrop: readBackdrop(backdrop) }),
      setCustomizing: (customizing) =>
        set(customizing ? { customizing, open: false, sheet: undefined } : { customizing }),
      resetSizes: () => set({ sizes: {} }),
      dismiss: (key) =>
        set((s) => ({
          dismissed: [...s.dismissed.filter((each) => each !== key), key].slice(-100),
        })),
      seen: [],
      see: (keys) =>
        set((s) => {
          const fresh = keys.filter((key) => !s.seen.includes(key));
          return fresh.length === 0 ? {} : { seen: [...s.seen, ...fresh].slice(-SEEN_KEPT) };
        }),
      setSize: (surface, size) =>
        set((s) => {
          const { [surface]: _gone, ...rest } = s.sizes;
          return {
            sizes: size === undefined ? rest : { ...rest, [surface]: size },
          };
        }),
      side: {
        tab: undefined,
        minimised: true,
        mock: undefined,
        preview: undefined,
        activity: false,
      },
      showSide: (tab, put) =>
        set((s) => ({
          side: { ...s.side, ...put, tab, minimised: false },
          open: true,
          sheet: undefined,
          customizing: false,
        })),
      minimiseSide: () => set((s) => ({ side: { ...s.side, minimised: true } })),
      showSheet: (sheet) =>
        set(sheet === undefined ? { sheet } : { sheet, open: true, customizing: false }),
      set: (on) => set({ on, open: false, customizing: false }),
      toggle: () => set((s) => ({ on: !s.on, open: false, customizing: false })),
      setOpen: (open) => set(open ? { open, customizing: false } : { open, sheet: undefined }),
      setDock: (dock) => set({ dock }),
      setSetupOpen: (setupOpen) => set({ setupOpen }),
      setSkin: (skin) => set({ skin }),
      setWorkspace: (workspaceId) =>
        set({
          workspaceId,
          all: false,
          focus: undefined,
          hosted: undefined,
          sheet: undefined,
        }),
      setAll: () => set({ all: true, focus: undefined, hosted: undefined, sheet: undefined }),
      setHosted: (hosted) => set({ hosted, focus: undefined, sheet: undefined }),
      setFocus: (focus) =>
        set((s) =>
          focus === undefined || s.focuses.some((f) => f.id === focus)
            ? { focus, hosted: undefined, sheet: undefined }
            : {},
        ),
      saveFocus: (source) =>
        set((s) => ({
          focuses: s.focuses.some((f) => f.id === source.id)
            ? s.focuses.map((f) => (f.id === source.id ? source : f))
            : [...s.focuses, source],
        })),
      removeFocus: (id) =>
        set((s) => ({
          focuses: s.focuses.filter((f) => f.id !== id),
          ...(s.focus === id ? { focus: undefined } : {}),
        })),
      setSendTo: (sendTo) => set({ sendTo }),
      link: ({ workspaceId, skin, pings }) => set({ workspaceId, hosted: undefined, skin, pings }),
      linkHosted: ({ hosted, skin, pings }) => set({ hosted, focus: undefined, skin, pings }),
      listening: false,
      setListening: (listening) => set({ listening }),
    }),
    {
      name: "gram.companion",
      version: 2,
      migrate: (stored, version) =>
        version < 2 &&
        stored !== null &&
        typeof stored === "object" &&
        "skin" in stored &&
        stored.skin === "pebble"
          ? { ...stored, skin: DEFAULT_SKIN_ID }
          : stored,
      storage: setupStorage(),
      partialize: ({
        on,
        dedicated,
        dock,
        workspaceId,
        all,
        sendTo,
        hosted,
        skin,
        pings,
        sizes,
        dismissed,
        seen,
        backdrop,
        animations,
        focuses,
        focus,
        globalKeys,
      }) => ({
        seen,
        focuses,
        focus,
        globalKeys: {
          summon: globalKeys.summon ?? OFF,
          talk: globalKeys.talk ?? OFF,
        },
        all,
        sendTo,
        hosted,
        backdrop,
        animations,
        dismissed,
        on,
        dedicated,
        dock,
        workspaceId,
        skin,
        pings,
        sizes,
      }),
      merge: (stored, current) => {
        const {
          on,
          dedicated,
          dock,
          workspaceId,
          all,
          sendTo,
          hosted,
          skin,
          pings,
          sizes,
          dismissed,
          seen,
          backdrop,
          animations,
          focuses,
          focus,
          globalKeys,
        } = (stored ?? {}) as {
          seen?: unknown;
          focuses?: unknown;
          focus?: unknown;
          globalKeys?: { summon?: unknown; talk?: unknown };
          all?: unknown;
          sendTo?: unknown;
          hosted?: unknown;
          backdrop?: unknown;
          animations?: unknown;
          dismissed?: unknown;
          on?: unknown;
          dedicated?: unknown;
          dock?: unknown;
          workspaceId?: unknown;
          skin?: unknown;
          pings?: unknown;
          sizes?: { chat?: unknown; sheet?: unknown };
        };
        const chat = readSize(sizes?.chat);
        const sheet = readSize(sizes?.sheet);
        const kept = readFocuses(focuses);
        return {
          ...current,
          focuses: kept,
          focus: typeof focus === "string" && kept.some((f) => f.id === focus) ? focus : undefined,
          on: on === true,
          dedicated: dedicated === true,
          dock: readDock(dock),
          ...(typeof workspaceId === "string" ? { workspaceId } : {}),
          all: all !== false,
          ...(typeof sendTo === "string" ? { sendTo } : {}),
          hosted: readHosted(hosted),
          skin: typeof skin === "string" ? skin : current.skin,
          pings: pings !== false,
          backdrop: readBackdrop(backdrop),
          animations: animations !== false,
          globalKeys: {
            summon: readGlobalKey(globalKeys?.summon, DEFAULT_GLOBAL_KEYS.summon),
            talk: readGlobalKey(globalKeys?.talk, DEFAULT_GLOBAL_KEYS.talk),
          },
          dismissed: Array.isArray(dismissed)
            ? dismissed.filter((each): each is string => typeof each === "string")
            : [],
          seen: Array.isArray(seen)
            ? seen.filter((each): each is string => typeof each === "string").slice(-SEEN_KEPT)
            : [],
          sizes: {
            ...(chat === undefined ? {} : { chat }),
            ...(sheet === undefined ? {} : { sheet }),
          },
        };
      },
    },
  ),
);

/** A task's own sheet, where it stands and what it said last, without leaving the companion. */
export const openTask = (task: {
  readonly id: ThreadId;
  readonly title: string;
  readonly workspace?: string | undefined;
}): void =>
  useCompanion.getState().showSheet({
    kind: "task",
    threadId: task.id,
    title: task.title,
    ...(task.workspace === undefined ? {} : { workspace: task.workspace }),
  });

const onStorage = (event: StorageEvent) => {
  if (event.key === "gram.companion") void useCompanion.persist.rehydrate();
};

/** Another window saved the setup: take it, so the companion window follows a link made in full Gram. */
export function followStoredCompanion(): () => void {
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
