import { speakRepliesOn } from "@gram/contracts";
import { useId, useState } from "react";

import { Switch } from "@/components/ui/switch";
import { playTone } from "@/dictation/sounds";
import { useServerSettings } from "@/settings-sync/store";

import { SettingRow, Toggle } from "./fields";
import { useSaveSettings } from "./use-save-settings";

/** The tones dictation plays as it starts and stops listening, and their volume. */
export function SoundsRow({
  on,
  stored,
  onChange,
}: {
  on: boolean;
  stored: number;
  onChange: (patch: { sounds?: boolean; soundVolume?: number }) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<number>();
  const shown = draft ?? stored;
  const commit = () => {
    if (draft === undefined) return;
    setDraft(undefined);
    playTone("start", draft);
    onChange({ soundVolume: draft });
  };
  return (
    <SettingRow
      label="Sounds"
      htmlFor={id}
      description="A tone when dictation starts listening, and another when it stops."
      learnMore={<p>A tap or a discarded press makes none.</p>}
      keywords={["tone", "beep", "volume", "audio", "chime"]}
    >
      {on && (
        <input
          type="range"
          aria-label="Sound volume"
          data-testid="dictation-sound-volume"
          min={0.05}
          max={1}
          step={0.05}
          value={shown}
          aria-valuetext={`${Math.round(shown * 100)} %`}
          className="w-28 accent-primary"
          onChange={(event) => setDraft(Number(event.target.value))}
          onPointerUp={commit}
          onKeyUp={commit}
          onBlur={commit}
        />
      )}
      <Switch
        id={id}
        checked={on}
        onCheckedChange={(next) => {
          if (next) playTone("start", stored);
          onChange({ sounds: next });
        }}
      />
    </SettingRow>
  );
}

/** The companion reads the start of each reply aloud with the system's voice; off by default. */
export function SpeakRepliesRow({
  onChange,
  onError,
}: {
  onChange: () => void;
  onError: (cause: unknown) => void;
}) {
  const settings = useServerSettings((s) => s.settings);
  const save = useSaveSettings();
  if (settings === undefined) return null;
  return (
    <Toggle
      label="Read companion replies aloud"
      description="The companion says the first sentence or two of each reply with your system's voice."
      detail={
        window.gram?.platform === "linux" ? (
          <p className="text-meta text-muted-foreground">
            Needs a system voice: speech-dispatcher with a synthesizer such as espeak-ng.
          </p>
        ) : undefined
      }
      keywords={["speak", "read aloud", "voice", "text to speech", "companion"]}
      checked={speakRepliesOn(settings)}
      onChange={(next) => {
        onChange();
        save({ voice: { speakReplies: next } }).catch(onError);
      }}
    />
  );
}
