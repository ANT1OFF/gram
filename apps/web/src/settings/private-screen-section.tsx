import { privateScreenOn } from "@gram/contracts";
import { useState } from "react";

import { errorMessage } from "@/api/errors";
import { useServerSettings } from "@/settings-sync/store";

import { Toggle } from "./fields";
import { SettingsGroup } from "./settings-group";
import { useSaveSettings } from "./use-save-settings";

/** Words Settings search finds the group by. */
export const PRIVATE_SCREEN_KEYWORDS = [
  "computer use",
  "screen",
  "private screen",
  "background",
  "desktop",
  "click",
  "type",
];

/**
 * Settings → Agents → Private screen: whether threads may use a screen of Gram's own in the
 * background. On unless turned off; a thread still asks before its first use and before each app.
 */
export function PrivateScreenSection() {
  const settings = useServerSettings((s) => s.settings);
  const save = useSaveSettings();
  const [failed, setFailed] = useState<string>();
  if (!settings) return null;
  const checked = privateScreenOn(settings);
  const apply = (privateScreen: boolean) => {
    setFailed(undefined);
    save({ agents: { privateScreen } }).catch((e: unknown) => setFailed(errorMessage(e)));
  };
  return (
    <SettingsGroup
      label="Private screen"
      anchor="private-screen"
      description="Threads can use a screen of their own in the background."
      keywords={PRIVATE_SCREEN_KEYWORDS}
      testId="private-screen-settings"
    >
      <Toggle
        label="Private screen for threads"
        description="Apps start there, never on your screen. Each thread asks first, and before each app."
        learnMore={
          <p>
            The screen is a second desktop only the agent sees: your own screen, pointer and
            keyboard are not touched, and nothing of yours is captured. The companion shows it
            beside the chat while it is live, with Stop. Apps there run as you, with your files, so
            this is a guard and not a sandbox. Needs Linux with Hyprland so far.
          </p>
        }
        keywords={PRIVATE_SCREEN_KEYWORDS}
        checked={checked}
        onChange={apply}
        onReset={checked ? undefined : () => apply(true)}
        error={failed}
      />
    </SettingsGroup>
  );
}
