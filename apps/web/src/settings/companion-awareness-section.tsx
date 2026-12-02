import {
  companionAmbientOn,
  companionHiddenAppsOf,
  companionKeepsCaptures,
  companionLookModeOf,
  type CompanionLookMode,
} from "@gram/contracts";
import { useId, useState } from "react";

import { errorMessage } from "@/api/errors";
import { useServerSettings } from "@/settings-sync/store";

import { ConnectorEntries } from "./connector-entries";
import { Field, OptionGroup, SettingRow, Toggle } from "./fields";
import { SettingsGroup } from "./settings-group";
import { useSaveSettings } from "./use-save-settings";

/** Words Settings search finds the group by. */
export const COMPANION_AWARENESS_KEYWORDS = [
  "companion",
  "screen",
  "screenshot",
  "capture",
  "look at this",
  "window title",
  "focused app",
  "privacy",
  "password manager",
];

export const LOOK_OPTIONS: readonly { value: CompanionLookMode; label: string }[] = [
  { value: "ask", label: "Ask" },
  { value: "allow", label: "Allow" },
  { value: "off", label: "Off" },
];

const appProblem = (entry: string): string | undefined =>
  entry.trim().length > 120 ? "Keep a name under 120 characters." : undefined;

/**
 * Settings → Agents → Companion awareness: what the desktop companion may know of the person's own
 * screen. The focused app and its title go with each message they send from it; "look at this"
 * takes one picture when they ask; titles of the apps listed stay private.
 */
export function CompanionAwarenessSection() {
  const settings = useServerSettings((s) => s.settings);
  const save = useSaveSettings();
  const [failed, setFailed] = useState<{ field: string; message: string }>();
  const hiddenId = useId();
  if (!settings) return null;
  const apply = (field: string, patch: Parameters<typeof save>[0]) => {
    setFailed(undefined);
    save(patch).catch((e: unknown) => setFailed({ field, message: errorMessage(e) }));
  };
  const ambient = companionAmbientOn(settings);
  const look = companionLookModeOf(settings);
  const keep = companionKeepsCaptures(settings);
  return (
    <SettingsGroup
      label="Companion awareness"
      anchor="companion-awareness"
      description="What the companion knows of your screen, sent only with your own message."
      learnMore={
        <p>
          Read when you send a message or ask it to look, never in the background or on a timer. A
          picture is of the focused window alone, without the companion or anything over it, and you
          see it before it is sent. It goes only to this thread&apos;s agent, never to its workers
          or forks. Window titles reach the agent&apos;s own session history. On macOS a title and a
          picture need Screen Recording permission.
        </p>
      }
      keywords={COMPANION_AWARENESS_KEYWORDS}
      testId="companion-awareness-settings"
    >
      <Toggle
        label="Send what I'm in"
        description="The focused app and window title, as one line with each message."
        keywords={["ambient", "focused app", "window title"]}
        checked={ambient}
        onChange={(next) => apply("ambient", { companion: { ambient: next } })}
        onReset={ambient ? undefined : () => apply("ambient", { companion: { ambient: null } })}
        error={failed?.field === "ambient" ? failed.message : undefined}
      />
      <SettingRow
        label="Look at this"
        description="One picture of the focused window when you ask. Ask checks once per thread."
        onReset={look === "ask" ? undefined : () => apply("look", { companion: { look: null } })}
        error={failed?.field === "look" ? failed.message : undefined}
      >
        <OptionGroup
          label="Look at this"
          options={LOOK_OPTIONS}
          value={look}
          onChange={(next) => apply("look", { companion: { look: next } })}
        />
      </SettingRow>
      <Toggle
        label="Keep pictures"
        description="Keep pictures with their thread. Off deletes each once its turn ends."
        keywords={["retention", "delete", "screenshot"]}
        checked={keep}
        onChange={(next) => apply("keep", { companion: { keepCaptures: next } })}
        onReset={keep ? () => apply("keep", { companion: { keepCaptures: null } }) : undefined}
        error={failed?.field === "keep" ? failed.message : undefined}
      />
      <Field
        label="Hidden apps"
        description="Only the app's name is sent, and the companion won't take a picture of them."
        learnMore={
          <p>
            An entry matches an app&apos;s name, or words in a window&apos;s title, such as your
            bank&apos;s name for a browser tab. Case, spaces and punctuation don&apos;t count.
          </p>
        }
        keywords={["hidden", "deny list", "redact", "password manager", "bank"]}
        htmlFor={hiddenId}
      >
        <ConnectorEntries
          id={hiddenId}
          entries={companionHiddenAppsOf(settings)}
          onChange={(hiddenApps) => save({ companion: { hiddenApps } })}
          problemOf={appProblem}
          placeholder="App or site name"
          emptyReason="Type an app first."
          testId="companion-hidden-apps"
        />
      </Field>
    </SettingsGroup>
  );
}
