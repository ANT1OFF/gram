import { voiceInputOn, type Settings } from "@gram/contracts";

import { useEmbedShell } from "@/embed/store";

import { isMac, type ShortcutGroup } from "./registry";

export interface ShortcutDefinition {
  id: string;
  /** Default keys; `keybindings.json` may override or disable them. */
  keys: string;
  label: string;
  group: ShortcutGroup;
  /** Listed only while this holds, for a shortcut of a feature that can be switched off. */
  listed?: (settings: Settings) => boolean;
  /** May be bound to one modifier held alone (`altright`), for push-to-talk. */
  loneModifier?: boolean;
}

/**
 * The chord that moves pane focus towards `key`. GNOME keeps Ctrl+Alt+arrows for switching
 * workspaces, so the window never sees them; the Linux app uses Alt+Shift+arrows.
 */
export const paneMoveKeys = (
  key: string,
  platform: string | undefined = typeof window === "undefined" ? undefined : window.gram?.platform,
): string => (platform === "linux" ? `alt+shift+${key}` : `mod+alt+${key}`);

/**
 * Dictation's default: Right ⌥ held on macOS, which few shortcuts use. Elsewhere Right Alt is AltGr
 * on many layouts, which types brackets, so the chord stays.
 */
export const DICTATE_KEYS = isMac() ? "altright" : "mod+shift+space";

/**
 * Next and previous thread: ⌘⌥] / ⌘⌥[ on macOS. Elsewhere Ctrl+Alt with a bracket is AltGr typing
 * the bracket on many layouts (`isAltGraphText`), so it never arrives as a shortcut: Ctrl+PgDn /
 * Ctrl+PgUp, the next and previous tab everywhere else.
 */
export const THREAD_STEP_KEYS = isMac()
  ? { next: "mod+alt+]", previous: "mod+alt+[" }
  : { next: "mod+pagedown", previous: "mod+pageup" };

const paneMove = (
  [
    ["left", "arrowleft"],
    ["right", "arrowright"],
    ["up", "arrowup"],
    ["down", "arrowdown"],
  ] as const
).map(([direction, key]): ShortcutDefinition => ({
  id: `pane.move-${direction}`,
  keys: paneMoveKeys(key),
  label: `Move focus ${direction}`,
  group: "Navigation",
}));

const layoutPresets = [1, 2, 3, 4, 5, 6].map((n): ShortcutDefinition => ({
  id: `layout.preset${n}`,
  keys: `ctrl+shift+${n}`,
  label: `Layout preset ${n}`,
  group: "Navigation",
}));

const workspaceSwitch = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): ShortcutDefinition => ({
  id: `workspace.switch${n}`,
  keys: `mod+${n}`,
  label: `Workspace ${n}`,
  group: "Navigation",
}));

/**
 * Every app shortcut and its default keys. Components still register their own handlers, but this is
 * the list Settings → Keyboard shows and `keybindings.json` ids refer to; a test keeps it in step
 * with the registrations.
 */
export const SHORTCUT_CATALOG: readonly ShortcutDefinition[] = [
  { id: "palette.open", keys: "mod+k", label: "Command palette", group: "App" },
  { id: "palette.actions", keys: "mod+shift+p", label: "Actions", group: "App" },
  { id: "overlay.shortcuts", keys: "?", label: "Keyboard shortcuts", group: "App" },
  {
    id: "overlay.shortcutsAnywhere",
    keys: "mod+/",
    label: "Keyboard shortcuts, also while typing",
    group: "App",
  },
  { id: "settings.open", keys: "mod+,", label: "Settings", group: "App" },
  { id: "settings.close", keys: "escape", label: "Leave settings", group: "App" },
  { id: "settings.search", keys: "mod+f", label: "Search settings", group: "App" },
  { id: "sidebar.toggle", keys: "mod+b", label: "Collapse / expand sidebar", group: "App" },
  { id: "panel.toggle", keys: "mod+alt+b", label: "Show / hide right panel", group: "App" },
  {
    id: "panel.restore",
    keys: "escape",
    label: "Restore expanded right panel or review",
    group: "App",
  },
  { id: "review.focus", keys: "mod+alt+f", label: "Focus review", group: "App" },
  { id: "focus.toggle", keys: "mod+shift+.", label: "Hide side panels", group: "App" },
  { id: "panel.refresh", keys: "mod+alt+r", label: "Refresh Diff / PR panel", group: "App" },
  { id: "diff.toggle", keys: "mod+d", label: "Show / hide the diff", group: "App" },
  { id: "sideChat.toggle", keys: "mod+alt+a", label: "Show / hide the side chat", group: "App" },
  {
    id: "diff.viewed",
    keys: "v",
    label: "Mark the file viewed and go to the next",
    group: "Navigation",
  },
  { id: "diff.nextHunk", keys: "n", label: "Next change in the diff", group: "Navigation" },
  {
    id: "diff.previousHunk",
    keys: "p",
    label: "Previous change in the diff",
    group: "Navigation",
  },
  { id: "sidebar.focus", keys: "mod+alt+s", label: "Focus sidebar", group: "App" },
  { id: "panel.focus", keys: "mod+alt+p", label: "Focus right panel", group: "App" },
  { id: "thread.new", keys: "mod+n", label: "New task", group: "Navigation" },
  {
    id: "thread.newInProject",
    keys: "mod+t",
    label: "New one-off thread",
    group: "Navigation",
  },
  {
    id: "window.openThread",
    keys: "mod+shift+o",
    label: "Open thread in new window",
    group: "Navigation",
  },
  { id: "window.new", keys: "mod+shift+n", label: "New window", group: "App" },
  {
    id: "thread.cycleNext",
    keys: "ctrl+tab",
    label: "Switch threads, most recent first (hold Ctrl)",
    group: "Navigation",
  },
  {
    id: "thread.cyclePrev",
    keys: "ctrl+shift+tab",
    label: "Switch threads backwards",
    group: "Navigation",
  },
  {
    id: "thread.next",
    keys: THREAD_STEP_KEYS.next,
    label: "Next thread in the sidebar",
    group: "Navigation",
  },
  {
    id: "thread.previous",
    keys: THREAD_STEP_KEYS.previous,
    label: "Previous thread in the sidebar",
    group: "Navigation",
  },
  {
    id: "thread.reopenClosed",
    keys: "mod+shift+t",
    label: "Reopen closed thread",
    group: "Thread",
  },
  {
    id: "thread.nextNeedsYou",
    keys: "mod+shift+u",
    label: "Next that needs you, at its turn",
    group: "Navigation",
  },
  {
    id: "needsYou.previous",
    keys: "mod+shift+y",
    label: "Previous that needs you, at its turn",
    group: "Navigation",
  },
  { id: "workers.open", keys: "mod+j", label: "Work", group: "Navigation" },
  { id: "work.next", keys: "j", label: "Next piece of work", group: "Navigation" },
  { id: "work.previous", keys: "k", label: "Previous piece of work", group: "Navigation" },
  { id: "work.good", keys: "a", label: "Looks good", group: "Navigation" },
  {
    id: "work.change",
    keys: "r",
    label: "Ask for changes, or send your comments",
    group: "Navigation",
  },
  { id: "work.ship", keys: "s", label: "Ship", group: "Navigation" },
  { id: "history.open", keys: "mod+shift+h", label: "History", group: "Navigation" },
  { id: "view.chat", keys: "mod+alt+1", label: "Chat", group: "Navigation" },
  { id: "inbox.open", keys: "mod+shift+i", label: "Inbox", group: "Navigation" },
  { id: "view.needsYou", keys: "mod+alt+3", label: "Inbox", group: "Navigation" },
  { id: "view.quiet", keys: "mod+alt+4", label: "Focus", group: "Navigation" },
  { id: "view.activity", keys: "mod+alt+5", label: "Show activity", group: "Navigation" },
  { id: "view.companion", keys: "mod+alt+6", label: "Companion mode", group: "Navigation" },
  { id: "quiet.leave", keys: "escape", label: "Leave Focus", group: "Navigation" },
  { id: "worker.back", keys: "escape", label: "Back to the orchestrator", group: "Navigation" },
  { id: "history.back", keys: "mod+[", label: "Back", group: "Navigation" },
  { id: "history.forward", keys: "mod+]", label: "Forward", group: "Navigation" },
  ...workspaceSwitch,
  { id: "split.toggle", keys: "mod+\\", label: "Open beside / split", group: "Navigation" },
  {
    id: "pane.maximize",
    keys: "mod+shift+enter",
    label: "Maximize / restore pane",
    group: "Navigation",
  },
  ...paneMove,
  { id: "pane.previous", keys: "mod+shift+[", label: "Focus previous pane", group: "Navigation" },
  { id: "pane.next", keys: "mod+shift+]", label: "Focus next pane", group: "Navigation" },
  ...layoutPresets,
  {
    id: "pane.close",
    keys: "mod+w",
    label: "Close pane (the thread keeps running)",
    group: "Navigation",
  },
  { id: "thread.find", keys: "mod+f", label: "Find in thread", group: "Thread" },
  {
    id: "thread.previousMessage",
    keys: "alt+arrowup",
    label: "Previous message",
    group: "Thread",
  },
  { id: "thread.nextMessage", keys: "alt+arrowdown", label: "Next message", group: "Thread" },
  { id: "message.copy", keys: "mod+shift+c", label: "Copy focused message", group: "Thread" },
  {
    id: "subagent.jump",
    keys: "mod+alt+j",
    label: "Jump to a running subagent (again for the next)",
    group: "Thread",
  },
  { id: "thread.rename", keys: "f2", label: "Rename thread…", group: "Thread" },
  { id: "thread.close", keys: "mod+alt+w", label: "Close thread…", group: "Thread" },
  { id: "approval.allow", keys: "1", label: "Allow once", group: "Thread" },
  { id: "approval.always", keys: "2", label: "Always allow this rule…", group: "Thread" },
  { id: "approval.deny", keys: "3", label: "Deny", group: "Thread" },
  {
    id: "composer.send",
    keys: "mod+enter",
    label: "Send (steers while running)",
    group: "Composer",
  },
  { id: "composer.queue", keys: "alt+enter", label: "Queue for after the turn", group: "Composer" },
  {
    id: "composer.sendNewDraft",
    keys: "mod+alt+enter",
    label: "Send and start a new draft",
    group: "Composer",
  },
  { id: "composer.focus", keys: "mod+l", label: "Focus composer", group: "Composer" },
  { id: "composer.model", keys: "mod+shift+m", label: "Pick model", group: "Composer" },
  { id: "composer.effort", keys: "mod+shift+e", label: "Pick effort", group: "Composer" },
  { id: "composer.mode", keys: "mod+shift+a", label: "Pick mode", group: "Composer" },
  { id: "composer.stash", keys: "mod+s", label: "Stash the draft", group: "Composer" },
  {
    id: "composer.stop",
    keys: "mod+.",
    label: "Stop the turn (with a draft: interrupt with it)",
    group: "Composer",
  },
  {
    id: "composer.dictate",
    keys: DICTATE_KEYS,
    label: "Dictate: hold to talk",
    group: "Composer",
    listed: voiceInputOn,
    loneModifier: true,
  },
  {
    id: "composer.acceptSuggestion",
    keys: "arrowright",
    label: "Accept the suggestion (while one shows)",
    group: "Composer",
  },
  {
    id: "composer.acceptSuggestionWord",
    keys: "alt+arrowright",
    label: "Accept the suggestion's next word (while one shows)",
    group: "Composer",
  },
  {
    id: "composer.nextSuggestion",
    keys: "alt+arrowdown",
    label: "Next suggestion (while one shows)",
    group: "Composer",
  },
  {
    id: "composer.previousSuggestion",
    keys: "alt+arrowup",
    label: "Previous suggestion (while one shows)",
    group: "Composer",
  },
  {
    id: "draft.create",
    keys: "mod+enter",
    label: "Start the chat or task, or create the workspace",
    group: "Composer",
  },
  {
    id: "draft.where",
    keys: "mod+shift+l",
    label: "Change where a new task runs",
    group: "Composer",
  },
  { id: "terminal.zoomIn", keys: "mod+=", label: "Zoom in terminal", group: "Terminal" },
  { id: "terminal.zoomOut", keys: "mod+-", label: "Zoom out terminal", group: "Terminal" },
  { id: "terminal.zoomReset", keys: "mod+0", label: "Reset terminal zoom", group: "Terminal" },
  { id: "terminal.find", keys: "mod+f", label: "Find in terminal", group: "Terminal" },
  { id: "terminal.findNext", keys: "mod+g", label: "Find next in terminal", group: "Terminal" },
  {
    id: "terminal.findPrevious",
    keys: "mod+shift+g",
    label: "Find previous in terminal",
    group: "Terminal",
  },
];

/**
 * The catalog, with an embedding app's own words and keys for a permission ask
 * (`ShellContributions.approvals`). Its cards keep "Always allow" in a menu, without a key.
 */
export function shortcutCatalog(): readonly ShortcutDefinition[] {
  const { approvals } = useEmbedShell.getState();
  if (approvals === undefined) return SHORTCUT_CATALOG;
  const theirs = new Map([
    ["approval.allow", approvals.allow],
    ["approval.deny", approvals.deny],
  ]);
  return SHORTCUT_CATALOG.flatMap((definition) => {
    if (definition.id === "approval.always") return [];
    const answer = theirs.get(definition.id);
    return [answer ? { ...definition, keys: answer.keys, label: answer.label } : definition];
  });
}

export const catalogKeys = (id: string): string | undefined =>
  shortcutCatalog().find((definition) => definition.id === id)?.keys;

/** The catalog as the shortcut lists show it: without shortcuts of features switched off. */
export const listedShortcuts = (
  catalog: readonly ShortcutDefinition[],
  settings: Settings | undefined,
): readonly ShortcutDefinition[] =>
  catalog.filter(
    (definition) =>
      definition.listed === undefined || (settings !== undefined && definition.listed(settings)),
  );
