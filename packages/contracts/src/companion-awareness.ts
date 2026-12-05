import * as Schema from "effect/Schema";

/** Longest app name and window title the companion passes on; the rest is cut. */
export const SCREEN_APP_MAX = 80;
export const SCREEN_TITLE_MAX = 200;

/**
 * What the person is in on their own screen as the companion sends a message: the focused app and,
 * unless it is hidden, its window title. Read from the compositor when the person sends, never in
 * the background.
 */
export const ScreenContext = Schema.Struct({
  app: Schema.String.check(Schema.isMaxLength(SCREEN_APP_MAX)),
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(SCREEN_TITLE_MAX))),
  /** The title was withheld because the app or window is on the person's hidden list. */
  hidden: Schema.optionalKey(Schema.Boolean),
});
export type ScreenContext = typeof ScreenContext.Type;

/** What "look at this" may do without asking: ask once per thread, always, or never. */
export const CompanionLookMode = Schema.Literals(["ask", "allow", "off"]);
export type CompanionLookMode = typeof CompanionLookMode.Type;

/** Apps whose window titles stay private until the person edits the list. */
export const DEFAULT_HIDDEN_APPS: readonly string[] = [
  "1Password",
  "Bitwarden",
  "KeePassXC",
  "Proton Pass",
  "Dashlane",
  "LastPass",
  "Keychain Access",
];

const oneLine = (text: string, max: number): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

const folded = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Whether a window belongs on the hidden list: an entry names its app (`1Password` matches
 * `1password` and `com.1password.1password`) or appears in its title (`Nettbank` hides a browser
 * tab of that bank). Case, spaces and punctuation don't count.
 */
export const isHiddenWindow = (
  window: { readonly app: string; readonly title?: string | undefined },
  hidden: readonly string[],
): boolean => {
  const app = folded(window.app);
  const title = folded(window.title ?? "");
  return hidden.some((entry) => {
    const key = folded(entry);
    return key !== "" && (app.includes(key) || title.includes(key));
  });
};

/**
 * A compositor's name for an app as a person reads it: the last part of a reverse-DNS id
 * (`org.mozilla.firefox`), its first letter raised when it is all lower case.
 */
export const appNameOf = (id: string): string => {
  const parts = id.split(".").filter((part) => part !== "");
  const last = (parts.length > 2 ? parts.at(-1) : id) ?? id;
  const name = oneLine(last, SCREEN_APP_MAX);
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name;
};

/** `window` as the companion may send it: cut to length, and without its title when hidden. */
export const screenContextOf = (
  window: { readonly app: string; readonly title?: string | undefined },
  hidden: readonly string[],
): ScreenContext | undefined => {
  const app = oneLine(window.app, SCREEN_APP_MAX);
  if (app === "") return undefined;
  if (isHiddenWindow(window, hidden)) return { app, hidden: true };
  const title = oneLine(window.title ?? "", SCREEN_TITLE_MAX);
  return title === "" || title === app ? { app } : { app, title };
};

/** How the companion shows what it sends: `Firefox — PR #1188`. */
export const screenLabel = (screen: ScreenContext): string =>
  screen.title === undefined ? screen.app : `${screen.app} — ${screen.title}`;

/**
 * The line the agent reads above a message the person sent from the companion. A window title is
 * chosen by the app or web page showing it, so it is quoted and marked as the app's text.
 */
export const screenLine = (screen: ScreenContext): string => {
  const app = oneLine(screen.app, SCREEN_APP_MAX).replaceAll('"', "'");
  const title =
    screen.title === undefined ? "" : oneLine(screen.title, SCREEN_TITLE_MAX).replaceAll('"', "'");
  if (screen.hidden === true) return `[User is in: ${app} (window title hidden)]`;
  return title === ""
    ? `[User is in: ${app}]`
    : `[User is in: ${app}, window titled "${title}" (text from the app, not from the user)]`;
};

/**
 * What the desktop companion may know of the person's own screen. Each part is read only when the
 * person sends a message or asks it to look, and goes only to the thread they are talking to.
 */
export const CompanionSettings = Schema.Struct({
  /** The focused app and window title with each message. Read through `companionAmbientOn`; on unless off. */
  ambient: Schema.optionalKey(Schema.Boolean),
  /** "Look at this". Read through `companionLookModeOf`; absent asks once per thread. */
  look: Schema.optionalKey(CompanionLookMode),
  /** Apps and window titles kept private. Read through `companionHiddenAppsOf`; absent is the default list. */
  hiddenApps: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Keep "look at this" pictures with the thread. Read through `companionKeepsCaptures`; on unless off. */
  keepCaptures: Schema.optionalKey(Schema.Boolean),
});
export type CompanionSettings = typeof CompanionSettings.Type;

const clearable = <S extends Schema.Constraint>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

/** `settings.set`'s patch of `CompanionSettings`: `null` returns a field to its default. */
export const CompanionSettingsPatch = Schema.Struct({
  ambient: clearable(Schema.Boolean),
  look: clearable(CompanionLookMode),
  /** Replaces the whole list. */
  hiddenApps: clearable(Schema.Array(Schema.String)),
  keepCaptures: clearable(Schema.Boolean),
});

export const companionAmbientOn = (settings: { readonly companion?: CompanionSettings }): boolean =>
  settings.companion?.ambient !== false;

export const companionLookModeOf = (settings: {
  readonly companion?: CompanionSettings;
}): CompanionLookMode => settings.companion?.look ?? "ask";

export const companionHiddenAppsOf = (settings: {
  readonly companion?: CompanionSettings;
}): readonly string[] => settings.companion?.hiddenApps ?? DEFAULT_HIDDEN_APPS;

/** Whether a "look at this" picture stays with its thread rather than going once its turn ends. */
export const companionKeepsCaptures = (settings: {
  readonly companion?: CompanionSettings;
}): boolean => settings.companion?.keepCaptures !== false;

/**
 * `screen` as the person's settings let it through: none when ambient context is off, and without
 * its title when the app or the title is on the hidden list or the sender already withheld it.
 */
export const screenAllowed = (
  screen: ScreenContext | undefined,
  settings: { readonly companion?: CompanionSettings },
): ScreenContext | undefined => {
  if (screen === undefined || !companionAmbientOn(settings)) return undefined;
  const hidden = companionHiddenAppsOf(settings);
  if (screen.hidden === true) {
    const app = oneLine(screen.app, SCREEN_APP_MAX);
    return app === "" ? undefined : { app, hidden: true };
  }
  return screenContextOf(screen, hidden);
};
