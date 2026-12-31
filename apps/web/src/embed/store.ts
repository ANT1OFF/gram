import { embeddingOn, type Settings } from "@gram/contracts";
import type { ComponentType } from "react";
import { useMatches } from "@tanstack/react-router";
import { create } from "zustand";

import type {
  ShellApprovals,
  ShellAttention,
  ShellContributions,
  ShellDocument,
  ShellFrame,
  ShellNavigationGroup,
  ShellNewForms,
  ShellNavigationItem,
  ShellNavigationPlacement,
  ShellNewEntry,
  ShellPageProps,
  ShellPalette,
  ShellPanel,
  ShellEnvironments,
  ShellRepositories,
  ShellSettings,
  ShellSidebar,
  ShellSlotProps,
  ShellMachines,
  ShellModels,
  ShellThreadsPage,
  ShellToolCard,
  ShellToolCardProps,
  ShellVoice,
  ShellWorkspaceActionProps,
} from "./contract";

/**
 * What an app in front of Gram added to the shell (`mountGram`). Empty on Gram's own: every slot
 * that reads it then draws nothing, and the app is as it is without this.
 */
export interface EmbedShellState {
  readonly navigation: readonly ShellNavigationGroup[];
  readonly workspaceSwitcher: ComponentType<ShellSlotProps> | undefined;
  /** The added pages' names, by their path as the router has it. Set once, at mount. */
  readonly titles: Readonly<Record<string, string>>;
  /** Whether the sidebar lists Gram's workspaces and threads. */
  readonly threads: "shown" | "hidden";
  /** Where the right panel and its toggle are offered: everywhere, on Gram's own. */
  readonly panel: ShellPanel;
  /** What needs someone, as the embedding app counts it; Gram's own count while undefined. */
  readonly attention: ShellAttention | undefined;
  /** The page of every thread, as the embedding app words it; Gram's own words while empty. */
  readonly threadsPage: ShellThreadsPage;
  readonly machines: ShellMachines;
  /** `ShellContributions.signedInAs`. */
  readonly signedInAs: string | undefined;
  /** The prompt box's model list as the embedding app narrows it; every model while empty. */
  readonly models: ShellModels;
  /** The pages and commands the embedding app adds to the palette; none while empty. */
  readonly palette: ShellPalette;
  /** What New starts in place of Gram's menu; the menu while undefined. */
  readonly newEntry: ShellNewEntry | undefined;
  /** Mounted by an app in front of Gram on a server with hosted features on. Set once, at mount. */
  readonly hosted: boolean;
  /** Mounted by another app (`mountGram`) rather than Gram's own page. Set once, at mount. */
  readonly mounted: boolean;
  /** The page at `/` in place of Gram's home. Set once, at mount. */
  readonly home: ComponentType<ShellPageProps> | undefined;
  /** The embedding app's forms for starting work. Set once, at mount. */
  readonly newForms: ShellNewForms;
  /** The open sidebar's look, its head and its account. */
  readonly sidebar: ShellSidebar;
  /** The embedding app's cards under its own tools' calls. Set once, at mount. */
  readonly toolCards: readonly ShellToolCard[];
  /** The browser tab's title; Gram's own while empty. */
  readonly document: ShellDocument;
  /** Where "Add repository" lists repositories; the server's `gh` listing while undefined. */
  readonly repositories: ShellRepositories | undefined;
  /** The environments a workspace's machine may start in; no choice while undefined. */
  readonly environments: ShellEnvironments | undefined;
  /** Which of Gram's Settings pages stay and the app's own: all of Gram's while empty. Set once. */
  readonly settings: ShellSettings;
  /** Dictation as the embedding app words it; Gram's own words while undefined. Set once. */
  readonly voice: ShellVoice | undefined;
  /** How a permission ask is answered; Gram's own words and keys while undefined. Set once. */
  readonly approvals: ShellApprovals | undefined;
  /** The embedding app's control for the workspace the window is on; none while undefined. */
  readonly workspaceAction: ComponentType<ShellWorkspaceActionProps> | undefined;
  /**
   * `pane`: the app draws no navigation or title bar of its own, inside another app's window
   * (`MountOptions.chrome`). Set once, at mount, whether or not the server's hosted features are on.
   */
  readonly chrome: "window" | "pane";
  /** The embedding app's own frame around Gram; Gram draws its navigation while undefined. */
  readonly frame: ShellFrame | undefined;
  /** Where HTML files are shown as pages (`MountOptions.pageFrame`); nowhere while undefined. */
  readonly pageFrame: string | undefined;
}

export const useEmbedShell = create<EmbedShellState>()(() => ({
  navigation: [],
  workspaceSwitcher: undefined,
  titles: {},
  threads: "shown",
  panel: "shown",
  hosted: false,
  mounted: false,
  attention: undefined,
  threadsPage: {},
  machines: {},
  signedInAs: undefined,
  models: {},
  palette: {},
  newEntry: undefined,
  home: undefined,
  newForms: {},
  sidebar: {},
  toolCards: [],
  document: {},
  repositories: undefined,
  environments: undefined,
  settings: {},
  voice: undefined,
  approvals: undefined,
  workspaceAction: undefined,
  chrome: "window",
  frame: undefined,
  pageFrame: undefined,
}));

/** What the store holds before anything is added, and again after `unmount`. */
export const EMPTY_SHELL: EmbedShellState = {
  navigation: [],
  workspaceSwitcher: undefined,
  titles: {},
  threads: "shown",
  panel: "shown",
  hosted: false,
  mounted: false,
  attention: undefined,
  threadsPage: {},
  machines: {},
  signedInAs: undefined,
  models: {},
  palette: {},
  newEntry: undefined,
  home: undefined,
  newForms: {},
  sidebar: {},
  toolCards: [],
  document: {},
  repositories: undefined,
  environments: undefined,
  settings: {},
  voice: undefined,
  approvals: undefined,
  workspaceAction: undefined,
  chrome: "window",
  frame: undefined,
  pageFrame: undefined,
};

/** Whether the app is in another app's pane, drawing no navigation or title bar of its own. */
export const usePaneChrome = (): boolean => useEmbedShell((s) => s.chrome === "pane");

/**
 * Whether Gram's own Settings page `id` stays: always on Gram's own, and on an embedding app's
 * when it keeps it.
 */
export const gramSettingKept = (settings: ShellSettings, id: string): boolean =>
  settings.gram === undefined || settings.gram.includes(id);

/** Whether Gram's Settings page `id` stays, read in a component. */
export const useGramSettingKept = (id: string) =>
  useEmbedShell((s) => gramSettingKept(s.settings, id));

/** The embedding app's word for a workspace of threads ("Project"); "Workspace" on Gram's own. */
export const useThreadsWorkspaceNoun = () =>
  useEmbedShell((s) => s.threadsPage.workspaces?.noun ?? "Workspace");

/** Whether the page in view is one the embedding app added, its home among them. */
export const useHostPage = () => {
  const titles = useEmbedShell((s) => s.titles);
  const path = useMatches({ select: (matches) => matches.at(-1)?.fullPath as string | undefined });
  return path !== undefined && titles[path] !== undefined;
};

/** Whether the open sidebar is drawn in the embedding app's `roomy` look: never on Gram's own. */
export const useRoomySidebar = () => useEmbedShell((s) => s.sidebar.look === "roomy");

/** Whether an app in front of Gram supplies the home page: Gram's first run is then never shown. */
export const useHostHome = () => useEmbedShell((s) => s.home !== undefined);

/**
 * Whether the right panel is offered on a page: everywhere on Gram's own; under `panel: "code"`,
 * only on a thread in view that works in a git repository, or on an orchestrator, whose pane lists
 * its workers (and only them, unless it works in a repository itself: `panelWorkersOnly`).
 */
export const panelOffered = (
  panel: ShellPanel,
  page: {
    readonly threadInView: boolean;
    readonly threadInRepo: boolean;
    readonly orchestrator?: boolean;
  },
): boolean =>
  panel === "shown" || (page.threadInView && (page.threadInRepo || page.orchestrator === true));

/**
 * Whether the pane offers an orchestrator's workers and nothing of its own: under `panel: "code"`,
 * on an orchestrator outside a repository, its Diff, Files and Terminal stay out.
 */
export const panelWorkersOnly = (
  panel: ShellPanel,
  page: { readonly threadInRepo: boolean; readonly orchestrator: boolean },
): boolean => panel === "code" && page.orchestrator && !page.threadInRepo;

/** Whether `name` is one of the tools `pattern` is for: `*` stands for any run of characters. */
export const toolMatches = (pattern: string, name: string): boolean => {
  if (!pattern.includes("*")) return pattern === name;
  const parts = pattern.split("*");
  let at = 0;
  for (const [index, part] of parts.entries()) {
    if (index === 0) {
      if (!name.startsWith(part)) return false;
      at = part.length;
    } else if (index === parts.length - 1) {
      return name.length - part.length >= at && name.endsWith(part);
    } else {
      const found = name.indexOf(part, at);
      if (found === -1) return false;
      at = found + part.length;
    }
  }
  return true;
};

/** The embedding app's card for a tool, the first that matches its name; none on Gram's own. */
export const toolCardFor = (
  cards: readonly ShellToolCard[],
  name: string,
): ComponentType<ShellToolCardProps> | undefined =>
  cards.find((card) => toolMatches(card.tool, name))?.component;

export const useHostToolCard = (name: string) =>
  useEmbedShell((s) => toolCardFor(s.toolCards, name));

/** The embedding app's tool cards (`shell.toolCards`), none on Gram's own. */
export const useHostToolCards = () => useEmbedShell((s) => s.toolCards);

/** What the list of a workspace's work is called: "Work", unless the embedding app gave another. */
export const useWorkersWord = () => useEmbedShell((s) => s.threadsPage.kinds?.workers ?? WORK_WORD);

const WORK_WORD = "Work";

/** The name of the page of every thread: "Threads", unless the embedding app gave another. */
export const useThreadsTitle = () => useEmbedShell((s) => s.threadsPage.title ?? "Threads");

/** Where every thread is listed: Gram's own page, unless the embedding app has one in its place. */
export const useThreadsPath = () => useEmbedShell((s) => s.threadsPage.at ?? "/threads");

/**
 * The embedding app's word for a thread in no workspace, wherever one is named: the page of every
 * thread, the New form's choice and a thread's header. Undefined on Gram's own, which says Solo
 * and, in the New form, Chat.
 */
export const useSoloWord = () => useEmbedShell((s) => s.threadsPage.kinds?.solo);

/** The New form's Who does it as the embedding app narrows and words it: undefined on Gram's own. */
export const useNewForm = () => useEmbedShell((s) => s.threadsPage.newForm);

/** Whether the sidebar lists Gram's own workspaces and threads: always, on Gram's own. */
export const useThreadsListed = () => useEmbedShell((s) => s.threads === "shown");

/**
 * What a mount takes of `shell`: all of it from a server whose hosted features are on, and nothing
 * from any other, where the app stays exactly as it is on its own.
 */
export const shellFor = (settings: Settings, shell: ShellContributions | undefined) =>
  embeddingOn(settings) ? (shell ?? {}) : {};

const OWN = new Set([
  "",
  "t",
  "w",
  "new",
  "new-task",
  "new-workspace",
  "settings",
  "threads",
  "usage",
]);

/**
 * Why `path` can't be an added page's, or undefined when it can: it must be a path of its own,
 * outside Gram's, and no two pages may share one.
 */
export const routeProblem = (path: string, taken: ReadonlySet<string>): string | undefined => {
  if (!path.startsWith("/") || path.startsWith("//") || /[?#\s]/.test(path))
    return `"${path}" is not a path under the app`;
  const first = path.split("/")[1] ?? "";
  if (OWN.has(first)) return `"${path}" is one of Gram's own paths`;
  if (taken.has(path)) return `"${path}" is added twice`;
  return undefined;
};

/** Whether the window at `pathname` is at `to` or on a page under it. */
export const navigationCurrent = (pathname: string, to: string): boolean =>
  pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));

/**
 * The destination the window is at, among `items`: the one whose `to` it is at or under, or else
 * the first that lists where it is in `alsoAt`. Its `to`, or undefined at none.
 */
export const currentDestination = (
  pathname: string,
  items: readonly Pick<ShellNavigationItem, "to" | "alsoAt">[],
): string | undefined =>
  (
    items.find((item) => navigationCurrent(pathname, item.to)) ??
    items.find((item) => item.alsoAt?.some((path) => navigationCurrent(pathname, path)))
  )?.to;

/** The groups worth showing: each with a destination, ids told apart, empty ones left out. */
export const shownNavigation = (
  groups: readonly ShellNavigationGroup[],
): readonly ShellNavigationGroup[] => {
  const seen = new Set<string>();
  return groups.flatMap((group) => {
    if (seen.has(group.id) || group.items.length === 0) return [];
    seen.add(group.id);
    const ids = new Set<string>();
    const items = group.items.filter((item) => {
      if (ids.has(item.id) || !item.to.startsWith("/")) return false;
      ids.add(item.id);
      return true;
    });
    return items.length === 0 ? [] : [{ ...group, items }];
  });
};

/** The shown groups listed at `placement` in the sidebar; a group that names none is at the foot. */
export const navigationAt = (
  groups: readonly ShellNavigationGroup[],
  placement: ShellNavigationPlacement,
): readonly ShellNavigationGroup[] =>
  shownNavigation(groups).filter((group) => (group.placement ?? "foot") === placement);

/** Whether a group's heading opens and closes its rows: asked for, and with a heading to do it. */
export const foldable = (group: ShellNavigationGroup): boolean =>
  group.collapsible === true && group.label !== undefined && group.label.trim() !== "";

/**
 * Whether a group's rows are open: always, unless it folds; then as the person last left it, or
 * as the embedding app starts it.
 */
export const groupOpen = (group: ShellNavigationGroup, kept: boolean | undefined): boolean =>
  !foldable(group) || (kept ?? group.collapsed !== true);

/**
 * The rows a group shows: all of them while open; closed, only the row the window is at, so the
 * place stays in sight.
 */
export const shownRows = (
  group: ShellNavigationGroup,
  open: boolean,
  at: string | undefined,
): readonly ShellNavigationItem[] =>
  open ? group.items : group.items.filter((item) => item.to === at);

/** What a closed group's heading counts: the sum of its hidden rows' counts, or nothing. */
export const hiddenCount = (
  group: ShellNavigationGroup,
  open: boolean,
  at: string | undefined,
): number | undefined =>
  open
    ? undefined
    : shownCount(
        group.items
          .filter((item) => item.to !== at)
          .reduce((sum, item) => sum + (shownCount(item.count) ?? 0), 0),
      );

/** A row's count as drawn: a whole number above 0, or nothing. */
export const shownCount = (count: number | undefined): number | undefined =>
  count !== undefined && Number.isFinite(count) && count >= 1 ? Math.floor(count) : undefined;

/** The page a group's heading opens: its `to` where it has a heading and a path under the app. */
export const headingTo = (group: ShellNavigationGroup): string | undefined =>
  group.label !== undefined &&
  group.label.trim() !== "" &&
  group.to !== undefined &&
  group.to.startsWith("/") &&
  !group.to.startsWith("//") &&
  !/[?#\s]/.test(group.to)
    ? group.to
    : undefined;

/** A destination's name with its group's, where it has one: "Govern: Policies". */
export const itemName = (group: ShellNavigationGroup, label: string): string =>
  group.label === undefined || group.label.trim() === "" ? label : `${group.label}: ${label}`;

/** What a machine started on demand is called here: the embedding app's word, or "machine". */
export const useMachineNoun = () =>
  useEmbedShell((s) => {
    const noun = s.machines.noun?.trim().toLowerCase();
    return noun !== undefined && /^[a-z][a-z -]{0,30}$/.test(noun) ? noun : "machine";
  });

/** Whether a machine started on demand reaches every repository of the person's, unasked. */
export const useMachineReachesTheirs = () =>
  useEmbedShell((s) => s.machines.repositories === "theirs");

/** Whether something that waits on `person` alone waits on somebody else than who is signed in. */
export const useWaitsOnAnother = (person: string) =>
  useEmbedShell((s) => s.signedInAs !== undefined && s.signedInAs !== person);

/** Whether the deployment keeps merging to people, whatever the autonomy (`ShellMachines.merges`). */
export const usePersonMerges = () => useEmbedShell((s) => s.machines.merges === "person");

/** The deployment's lines about a machine started on demand, at most five, each kept short. */
export const useMachineFacts = () =>
  useEmbedShell((s) => s.machines.facts)
    ?.slice(0, 5)
    .filter((each) => each.length <= 120) ?? [];

/** The embedding app's own frame, when it draws the navigation around Gram. */
export const useHostFrame = (): ShellFrame | undefined => useEmbedShell((s) => s.frame);
