import {
  DEFAULT_DICTATION_SOUND_VOLUME,
  dictationSoundVolumeOf,
  keepMicrophoneReadyOf,
  projectNamesOn,
  SPEECH_ACCURATE_MODELS,
  SPEECH_MODEL_FOR_STOP,
  speechModelBytes,
  speechModeOf,
  speechPerformanceOf,
  voiceInputOn,
  voiceVocabularyOf,
  type MicrophoneAccess,
  type SpeechMode,
  type SpeechModelId,
  type SpeechPerformance,
  type SpeechStatus,
} from "@gram/contracts";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useApi } from "@/api/context";
import { isMac } from "@/keyboard/registry";
import { errorMessage } from "@/api/errors";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { microphone } from "@/dictation/capture";
import { inOrder, useLifecyclePending } from "@/dictation/lifecycle";
import { askFirst, UNPRESSED } from "@/dictation/model-fetch";
import { onHostedSpeech, speechBridge, voiceAppName } from "@/dictation/speech-place";
import { stopSpeechProcess } from "@/dictation/use-dictation";
import { useEmbedShell } from "@/embed/store";
import { cn } from "@/lib/utils";
import { useServerSettings } from "@/settings-sync/store";
import { DialogShell } from "@/thread/dialog-shell";

import { DictateKeyRow } from "./dictate-key-row";
import { OptionGroup, SettingRow, Toggle } from "./fields";
import { SoundsRow, SpeakRepliesRow } from "./voice-output-rows";
import { SETTINGS_CARD, SETTINGS_STACK, SettingsGroup } from "./settings-group";
import { useSaveSettings } from "./use-save-settings";
import { VoiceCleanupRows } from "./voice-cleanup-rows";
import { VoiceVocabularyField } from "./voice-vocabulary-field";
import {
  PROJECT_NAMES_HELP,
  PROJECT_NAMES_MORE,
  YOUR_WORDS_HELP,
  YOUR_WORDS_MORE,
} from "./voice-vocabulary-model";
import {
  accurateFits,
  combinedProgress,
  FAILURE_TITLES,
  formatSize,
  installedBytes,
  LOCAL_HINTS_HELP,
  LOCAL_HINTS_HELP_EMBEDDED,
  LOCAL_HINTS_MORE,
  MODE_HELP,
  MODE_MORE,
  MODE_OPTIONS,
  progressOf,
  removeModels,
  STOP_HELP,
  STOP_LABELS,
  STOPS,
  stopOf,
} from "./voice-input-model";

const MODELS: readonly SpeechModelId[] = [
  ...STOPS.map((stop) => SPEECH_MODEL_FOR_STOP[stop]),
  ...SPEECH_ACCURATE_MODELS,
];

const accurateStatuses = (
  statuses: Readonly<Record<string, SpeechStatus | undefined>>,
): readonly SpeechStatus[] | undefined => {
  const known = SPEECH_ACCURATE_MODELS.flatMap((id) => statuses[id] ?? []);
  return known.length === SPEECH_ACCURATE_MODELS.length ? known : undefined;
};

function useSpeechStatuses(): Readonly<Record<string, SpeechStatus | undefined>> {
  const api = useApi();
  const [statuses, setStatuses] = useState<Record<string, SpeechStatus>>({});
  useEffect(() => {
    const abort = new AbortController();
    const follow = async (model: SpeechModelId, feed: AsyncIterable<SpeechStatus>) => {
      for await (const status of feed) setStatuses((current) => ({ ...current, [model]: status }));
    };
    for (const model of MODELS)
      follow(model, api.watchSpeechInstall(model, abort.signal)).catch((error: unknown) => {
        if (!abort.signal.aborted) console.error("voice input: watch", error);
      });
    return () => abort.abort();
  }, [api]);
  return statuses;
}

function useMicrophoneAccess(): MicrophoneAccess | undefined {
  const [access, setAccess] = useState<MicrophoneAccess>();
  useEffect(() => {
    const bridge = speechBridge();
    if (bridge === undefined) return;
    const read = () =>
      void bridge.microphoneAccess().then(setAccess, (error: unknown) => {
        console.error("voice input", error);
      });
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  return access;
}

/**
 * The voice input switch (`voice.enabled`), on unless turned off. On with no model yet, the composer
 * fetches it at the first dictation. Turned on here it shows the model's size and licence, then
 * downloads it; off deletes every variant from disk and stops the speech process.
 */
export function VoiceInputSwitch({ label, description }: { label: string; description: string }) {
  const api = useApi();
  const settings = useServerSettings((s) => s.settings);
  const save = useSaveSettings();
  const statuses = useSpeechStatuses();
  const [asking, setAsking] = useState<"on" | "off">();
  const [error, setError] = useState<string>();
  const pending = useLifecyclePending();
  const desktop = speechBridge() !== undefined;

  const on = settings !== undefined && voiceInputOn(settings);
  const stop = settings === undefined ? "balanced" : speechPerformanceOf(settings);
  const model = SPEECH_MODEL_FOR_STOP[stop];
  const current = statuses[model];
  const all = MODELS.map((id) => statuses[id]);

  const change = (step: () => Promise<void>) => {
    setAsking(undefined);
    setError(undefined);
    inOrder(step).catch((cause: unknown) => setError(errorMessage(cause)));
  };
  const accurate = accurateStatuses(statuses);
  const turnOn = (mode: SpeechMode) =>
    change(async () => {
      await save({ voice: { enabled: true, mode } });
      if (mode === "accurate")
        for (const id of SPEECH_ACCURATE_MODELS) await api.installSpeechModel(id);
      await api.installSpeechModel(model);
    });
  const turnOff = () =>
    change(async () => {
      await stopSpeechProcess();
      await removeModels(api, MODELS);
      await save({ voice: { enabled: false } });
    });

  const ask = speechBridge()?.models?.ask;
  const askInTheApp = async (put: NonNullable<typeof ask>, next: boolean) => {
    setError(undefined);
    if (next) {
      const wanted = accurateFits(current) ? "accurate" : "live";
      const mode = await askFirst(api, put, model, wanted);
      if (mode !== undefined) turnOn(mode);
      return;
    }
    const answer = await put({ to: "delete", models: MODELS });
    if (answer === "unpressed") throw new Error(UNPRESSED);
    if (answer === "all") turnOff();
  };

  return (
    <>
      <Toggle
        label={label}
        description={description}
        keywords={["dictation", "speech", "microphone", "mic", "transcribe", "voice", "enable"]}
        checked={on}
        disabled={pending || (!desktop && !on)}
        disabledReason={
          pending
            ? on
              ? "Turning voice input off…"
              : "Turning voice input on…"
            : "Voice input needs the Gram app; a browser has no speech process."
        }
        error={error}
        onChange={(next) => {
          if (ask === undefined) return setAsking(next ? "on" : "off");
          askInTheApp(ask, next).catch((cause: unknown) => setError(errorMessage(cause)));
        }}
      />
      {asking === "on" && current !== undefined && (
        <DownloadNotice
          status={current}
          accurate={accurateFits(current) ? accurate : undefined}
          onCancel={() => setAsking(undefined)}
          onDownload={turnOn}
        />
      )}
      {asking === "off" && (
        <DialogShell
          testId="voice-input-off"
          title="Turn off voice input?"
          description={
            installedBytes(all) > 0
              ? `This deletes the speech model from this computer, freeing ${formatSize(installedBytes(all))}. Turning it on again downloads it again.`
              : "This also stops any download under way."
          }
          onClose={() => setAsking(undefined)}
        >
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setAsking(undefined)}>
              Keep it on
            </Button>
            <Button variant="destructive" onClick={turnOff}>
              Turn off and delete
            </Button>
          </div>
        </DialogShell>
      )}
    </>
  );
}

/**
 * Settings → Voice: the switch, the key, the model's download, the microphone and the slider, or
 * where dictation is, in an embedding app's own words, when this window has none.
 */
export function VoiceInputSection() {
  const elsewhere = useEmbedShell((s) => s.voice?.elsewhere);
  if (elsewhere === undefined || speechBridge() !== undefined) return <VoiceInputRows />;
  return (
    <p className="text-reading text-muted-foreground" data-testid="voice-input-elsewhere">
      {elsewhere}
    </p>
  );
}

function VoiceInputRows() {
  const embedded = useEmbedShell((s) => s.voice);
  const api = useApi();
  const settings = useServerSettings((s) => s.settings);
  const save = useSaveSettings();
  const statuses = useSpeechStatuses();
  const [error, setError] = useState<string>();
  const pending = useLifecyclePending();
  const on = settings !== undefined && voiceInputOn(settings);

  if (!settings) return <p className="text-reading text-muted-foreground">Loading settings…</p>;
  const stop = speechPerformanceOf(settings);
  const mode = speechModeOf(settings);
  const current = statuses[SPEECH_MODEL_FOR_STOP[stop]];
  const accurate = accurateStatuses(statuses);
  const fail = (cause: unknown) => setError(errorMessage(cause));
  const ask = speechBridge()?.models?.ask;
  const start = (ids: readonly SpeechModelId[]) => {
    for (const id of ids)
      inOrder(async () => {
        const latest = useServerSettings.getState().settings;
        if (latest !== undefined && voiceInputOn(latest)) await api.installSpeechModel(id);
      }).catch(fail);
  };
  const download = (...ids: SpeechModelId[]) => {
    setError(undefined);
    if (ask === undefined) return start(ids);
    ask({ to: "download", models: ids }).then((answer) => {
      if (answer === "unpressed") setError(UNPRESSED);
      else if (answer === "all") start(ids);
    }, fail);
  };

  return (
    <div className={cn(SETTINGS_STACK, "text-reading")} data-testid="voice-input-settings">
      <div className={SETTINGS_CARD}>
        <VoiceInputSwitch
          label="Voice input"
          description="Dictate into the composer with its mic button or a key, recognised on this computer."
        />
        {on && <DictateKeyRow />}
        {on && (
          <SettingRow
            label="Vocabulary hints"
            description={embedded === undefined ? LOCAL_HINTS_HELP : LOCAL_HINTS_HELP_EMBEDDED}
            learnMore={<p>{LOCAL_HINTS_MORE}</p>}
            keywords={["hints", "vocabulary", "prompt", "names"]}
          />
        )}
        {on && current !== undefined && (
          <ModelRow
            status={current}
            fallback={fallbackStop(stop, statuses)}
            onDownload={download}
            disabled={pending}
          />
        )}
        {on && (
          <ModeRow
            mode={mode}
            disabled={pending}
            onChange={(next) => {
              setError(undefined);
              save({ voice: { mode: next } }).catch(fail);
            }}
          />
        )}
        {on && mode === "accurate" && accurate !== undefined && (
          <AccurateModelsRow
            statuses={accurate}
            disabled={pending}
            asksItself={ask === undefined}
            onDownload={() => download(...SPEECH_ACCURATE_MODELS)}
          />
        )}
        {on && <MicrophoneRow held={keepMicrophoneReadyOf(settings)} />}
        {on && (
          <Toggle
            label="Keep microphone ready"
            description="Catches the half second before you press. Audio stays in memory on this computer."
            detail={
              <p className="text-meta text-muted-foreground">
                The microphone stays open for 2 minutes after you{" "}
                {onHostedSpeech() ? "dictate" : "focus a composer or dictate"}, so{" "}
                {isMac() ? "the macOS" : "your system's"} microphone indicator stays lit.
              </p>
            }
            keywords={["microphone", "instant", "pre-roll", "indicator"]}
            checked={keepMicrophoneReadyOf(settings)}
            onReset={
              keepMicrophoneReadyOf(settings)
                ? () => {
                    setError(undefined);
                    microphone.keepReady(false);
                    save({ voice: { keepMicrophoneReady: false } }).catch(fail);
                  }
                : undefined
            }
            onChange={(next) => {
              setError(undefined);
              if (!next) microphone.keepReady(false);
              save({ voice: { keepMicrophoneReady: next } }).catch(fail);
            }}
          />
        )}
        {embedded === undefined && (
          <SpeakRepliesRow onChange={() => setError(undefined)} onError={fail} />
        )}
        {on && (
          <SoundsRow
            on={dictationSoundVolumeOf(settings) > 0}
            stored={settings.voice?.soundVolume ?? DEFAULT_DICTATION_SOUND_VOLUME}
            onChange={(patch) => {
              setError(undefined);
              save({ voice: patch }).catch(fail);
            }}
          />
        )}
        {on && (
          <VoiceCleanupRows
            settings={settings}
            onChange={(patch) => {
              setError(undefined);
              save({ voice: patch }).catch(fail);
            }}
          />
        )}
        {error !== undefined && <p className="text-meta text-destructive">{error}</p>}
      </div>
      {on && (
        <div className={SETTINGS_CARD}>
          <PerformanceSlider
            stop={stop}
            disabled={pending}
            needsDownload={
              current !== undefined && current.installed === undefined
                ? speechModelBytes(current.model)
                : undefined
            }
            onChange={(next) => {
              setError(undefined);
              save({ voice: { performance: next } }).catch(fail);
            }}
          />
          {error !== undefined && <p className="text-meta text-destructive">{error}</p>}
        </div>
      )}
      {on && (
        <SettingsGroup
          label="Vocabulary"
          description="Names and words dictation spells your way. Nothing here leaves this computer."
          keywords={["vocabulary", "dictionary", "spelling"]}
          testId="voice-vocabulary"
        >
          <Toggle
            label="Use this project's names"
            description={PROJECT_NAMES_HELP}
            learnMore={<p>{embedded?.projectNames ?? PROJECT_NAMES_MORE}</p>}
            keywords={["vocabulary", "names", "symbols", "files", "identifiers", "spelling"]}
            checked={projectNamesOn(settings)}
            onReset={
              projectNamesOn(settings)
                ? undefined
                : () => {
                    setError(undefined);
                    save({ voice: { projectNames: true } }).catch(fail);
                  }
            }
            onChange={(next) => {
              setError(undefined);
              save({ voice: { projectNames: next } }).catch(fail);
            }}
          />
          <SettingRow
            label="Your words"
            description={YOUR_WORDS_HELP}
            learnMore={<p>{YOUR_WORDS_MORE}</p>}
            keywords={["vocabulary", "sounds like", "spelling", "dictionary", "words"]}
            detail={
              <VoiceVocabularyField
                entries={voiceVocabularyOf(settings)}
                onChange={(next) => {
                  setError(undefined);
                  save({ voice: { vocabulary: next } }).catch(fail);
                }}
              />
            }
          />
        </SettingsGroup>
      )}
    </div>
  );
}

const fallbackStop = (
  stop: SpeechPerformance,
  statuses: Readonly<Record<string, SpeechStatus | undefined>>,
): SpeechPerformance | undefined => {
  if (statuses[SPEECH_MODEL_FOR_STOP[stop]]?.installed !== undefined) return undefined;
  return STOPS.find((other) => statuses[SPEECH_MODEL_FOR_STOP[other]]?.installed !== undefined);
};

function ConsentModel({ status }: { status: SpeechStatus }) {
  const { model } = status;
  return (
    <div className="flex flex-col gap-1">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-reading">
        <dt className="text-muted-foreground">Model</dt>
        <dd>{model.name}</dd>
        <dt className="text-muted-foreground">Download</dt>
        <dd>{formatSize(speechModelBytes(model))}</dd>
        <dt className="text-muted-foreground">Licence</dt>
        <dd>
          <a
            href={model.license.url}
            target="_blank"
            rel="noreferrer"
            className="text-link hover:underline"
          >
            {model.license.name}
          </a>
        </dd>
      </dl>
      <p className="text-meta text-muted-foreground">{model.license.attribution}.</p>
    </div>
  );
}

const totalSize = (statuses: readonly SpeechStatus[]) =>
  statuses.reduce((sum, status) => sum + speechModelBytes(status.model), 0);

const totalMemory = (statuses: readonly SpeechStatus[]) =>
  statuses.reduce((sum, status) => sum + status.model.memoryBytes, 0);

function DownloadNotice({
  status,
  accurate,
  onCancel,
  onDownload,
}: {
  status: SpeechStatus;
  accurate: readonly SpeechStatus[] | undefined;
  onCancel: () => void;
  onDownload: (mode: SpeechMode) => void;
}) {
  const everything = [status, ...(accurate ?? [])];
  const size = totalSize(everything);
  return (
    <DialogShell
      testId="voice-input-notice"
      title={accurate === undefined ? "Download the speech model?" : "Download the speech models?"}
      description="These recognise speech on this computer: audio and text never leave it."
      onClose={onCancel}
    >
      <div className="flex flex-col gap-3">
        {everything.map((each) => (
          <ConsentModel key={each.model.id} status={each} />
        ))}
      </div>
      <p className="text-reading">
        <span className="text-muted-foreground">In all: </span>
        {formatSize(size)}
        {status.freeBytes === undefined ? "" : ` (${formatSize(status.freeBytes)} free)`}, about{" "}
        {formatSize(totalMemory(everything))} of memory while dictating.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Not now
        </Button>
        {accurate !== undefined && (
          <Button variant="outline" onClick={() => onDownload("live")}>
            Live only, {formatSize(speechModelBytes(status.model))}
          </Button>
        )}
        <Button onClick={() => onDownload(accurate === undefined ? "live" : "accurate")}>
          Download {formatSize(size)}
        </Button>
      </div>
    </DialogShell>
  );
}

function ModeRow({
  mode,
  disabled,
  onChange,
}: {
  mode: SpeechMode;
  disabled: boolean;
  onChange: (mode: SpeechMode) => void;
}) {
  return (
    <SettingRow
      label="Transcription"
      description={MODE_HELP[mode]}
      learnMore={MODE_MORE[mode] === undefined ? undefined : <p>{MODE_MORE[mode]}</p>}
      keywords={["accuracy", "accurate", "live", "punctuation", "parakeet"]}
    >
      <OptionGroup
        label="Transcription"
        options={MODE_OPTIONS}
        value={mode}
        disabled={disabled}
        onChange={onChange}
      />
    </SettingRow>
  );
}

function AccurateModelsRow({
  statuses,
  disabled,
  asksItself,
  onDownload,
}: {
  statuses: readonly SpeechStatus[];
  disabled: boolean;
  asksItself: boolean;
  onDownload: () => void;
}) {
  const api = useApi();
  const [asking, setAsking] = useState(false);
  const progress = combinedProgress(statuses);
  const label = "Accurate models";
  const names = statuses.map((status) => status.model.name).join(" and ");
  const memory = `About ${formatSize(totalMemory(statuses))} more memory while dictating.`;
  const fallback = "Dictation stays Live until then.";
  switch (progress.kind) {
    case "ready":
      return (
        <SettingRow
          label={label}
          description={`${names}: ${formatSize(progress.sizeBytes)} on disk. ${statuses.map((status) => `${status.model.license.attribution}.`).join(" ")}`}
        >
          <span
            className="flex items-center gap-1.5 text-meta text-muted-foreground"
            data-testid="voice-accurate-ready"
          >
            <CircleCheck aria-hidden className="size-icon-row text-success" />
            Ready
          </span>
        </SettingRow>
      );
    case "downloading":
    case "verifying":
      return (
        <SettingRow
          label={label}
          description={
            progress.kind === "verifying"
              ? "Checking every file against its pinned digest…"
              : `Downloading ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}. ${fallback}`
          }
          detail={
            <ProgressBar
              value={progress.kind === "verifying" ? undefined : progress.receivedBytes}
              max={progress.kind === "verifying" ? undefined : progress.totalBytes}
            />
          }
        >
          {progress.kind === "downloading" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                for (const status of statuses) void api.cancelSpeechInstall(status.model.id);
              }}
            >
              Pause
            </Button>
          )}
        </SettingRow>
      );
    case "paused":
      return (
        <SettingRow
          label={label}
          description={`Paused at ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}. ${fallback}`}
          detail={<ProgressBar value={progress.receivedBytes} max={progress.totalBytes} />}
        >
          <Button size="sm" variant="outline" disabled={disabled} onClick={onDownload}>
            Resume
          </Button>
        </SettingRow>
      );
    case "absent":
      return (
        <SettingRow
          label={label}
          description={`${names} aren't downloaded. ${fallback}`}
          learnMore={<p>{memory}</p>}
        >
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            data-testid="voice-accurate-download"
            onClick={() => (asksItself ? setAsking(true) : onDownload())}
          >
            Download {formatSize(progress.totalBytes)}
          </Button>
          {asking && (
            <AccurateNotice
              statuses={statuses}
              onCancel={() => setAsking(false)}
              onDownload={() => {
                setAsking(false);
                onDownload();
              }}
            />
          )}
        </SettingRow>
      );
    case "failed":
      return (
        <SettingRow
          label={label}
          description="The download didn't finish."
          detail={
            <Alert variant="destructive" data-testid="voice-accurate-failed">
              <TriangleAlert aria-hidden />
              <AlertTitle>{FAILURE_TITLES[progress.reason]}</AlertTitle>
              <AlertDescription>{progress.message}</AlertDescription>
            </Alert>
          }
        >
          <Button size="sm" variant="outline" disabled={disabled} onClick={onDownload}>
            {progress.resumable ? "Resume" : "Try again"}
          </Button>
        </SettingRow>
      );
  }
}

function AccurateNotice({
  statuses,
  onCancel,
  onDownload,
}: {
  statuses: readonly SpeechStatus[];
  onCancel: () => void;
  onDownload: () => void;
}) {
  const size = totalSize(statuses);
  const free = statuses[0]?.freeBytes;
  return (
    <DialogShell
      testId="voice-accurate-notice"
      title="Download the Accurate models?"
      description="These recognise speech on this computer: audio and text never leave it."
      onClose={onCancel}
    >
      <div className="flex flex-col gap-3">
        {statuses.map((status) => (
          <ConsentModel key={status.model.id} status={status} />
        ))}
      </div>
      <p className="text-reading">
        <span className="text-muted-foreground">In all: </span>
        {formatSize(size)}
        {free === undefined ? "" : ` (${formatSize(free)} free)`}, about{" "}
        {formatSize(totalMemory(statuses))} more memory while dictating.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Not now
        </Button>
        <Button onClick={onDownload}>Download {formatSize(size)}</Button>
      </div>
    </DialogShell>
  );
}

function ModelRow({
  status,
  fallback,
  onDownload,
  disabled,
}: {
  status: SpeechStatus;
  fallback: SpeechPerformance | undefined;
  onDownload: (id: SpeechModelId) => void;
  disabled: boolean;
}) {
  const api = useApi();
  const progress = progressOf(status);
  const id = status.model.id;
  const label = "Speech model";
  const variant = STOP_LABELS[stopOf(id)];
  const using =
    fallback === undefined ? "" : ` Dictation uses the ${STOP_LABELS[fallback]} model until then.`;
  switch (progress.kind) {
    case "ready":
      return (
        <SettingRow
          label={label}
          description={`${status.model.name}, ${variant}: ${formatSize(progress.sizeBytes)} on disk. ${status.model.license.attribution}.`}
        >
          <span
            className="flex items-center gap-1.5 text-meta text-muted-foreground"
            data-testid="voice-model-ready"
          >
            <CircleCheck aria-hidden className="size-icon-row text-success" />
            Ready
          </span>
        </SettingRow>
      );
    case "downloading":
    case "verifying":
      return (
        <SettingRow
          label={label}
          description={
            progress.kind === "verifying"
              ? "Checking every file against its pinned digest…"
              : `Downloading ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}.${using}`
          }
          detail={
            <ProgressBar
              value={progress.kind === "verifying" ? undefined : progress.receivedBytes}
              max={progress.kind === "verifying" ? undefined : progress.totalBytes}
            />
          }
        >
          {progress.kind === "downloading" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => void api.cancelSpeechInstall(id)}
            >
              Pause
            </Button>
          )}
        </SettingRow>
      );
    case "paused":
      return (
        <SettingRow
          label={label}
          description={`Paused at ${formatSize(progress.receivedBytes)} of ${formatSize(progress.totalBytes)}.${using}`}
          detail={<ProgressBar value={progress.receivedBytes} max={progress.totalBytes} />}
        >
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onDownload(id)}>
            Resume
          </Button>
        </SettingRow>
      );
    case "absent":
      return (
        <SettingRow label={label} description={`The ${variant} model isn't downloaded.${using}`}>
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onDownload(id)}>
            Download {formatSize(progress.totalBytes)}
          </Button>
        </SettingRow>
      );
    case "failed":
      return (
        <SettingRow
          label={label}
          description="The download didn't finish."
          detail={
            <Alert variant="destructive" data-testid="voice-model-failed">
              <TriangleAlert aria-hidden />
              <AlertTitle>{FAILURE_TITLES[progress.reason]}</AlertTitle>
              <AlertDescription>{progress.message}</AlertDescription>
            </Alert>
          }
        >
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => onDownload(id)}>
            {progress.resumable ? "Resume" : "Try again"}
          </Button>
        </SettingRow>
      );
  }
}

function ProgressBar({ value, max }: { value: number | undefined; max: number | undefined }) {
  const ratio = value === undefined || max === undefined || max === 0 ? undefined : value / max;
  return (
    <div
      role="progressbar"
      aria-label="Speech model download"
      aria-valuemin={0}
      aria-valuemax={100}
      {...(ratio === undefined ? {} : { "aria-valuenow": Math.round(ratio * 100) })}
      className="h-1 w-full overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          "h-full rounded-full bg-primary/70",
          ratio === undefined && "w-1/3 opacity-60",
        )}
        style={ratio === undefined ? undefined : { width: `${ratio * 100}%` }}
      />
    </div>
  );
}

function MicrophoneRow({ held }: { held: boolean }) {
  const access = useMicrophoneAccess();
  const app = voiceAppName();
  if (access === undefined) return null;
  if (access === "unknown") {
    if (window.gram?.platform !== "linux") return null;
    return (
      <SettingRow
        label="Microphone"
        description={`Your system's default input, through PipeWire or PulseAudio. Linux doesn't ask per app: choose or unmute the microphone in your sound settings. ${
          held
            ? `${app} keeps it open while it's ready, and uses what it hears only when you dictate.`
            : `${app} listens only while you dictate.`
        }`}
      />
    );
  }
  const denied = access === "denied" || access === "restricted";
  return (
    <SettingRow
      label="Microphone"
      description={
        access === "granted"
          ? held
            ? `Allowed. ${app} keeps it open while it's ready, and uses what it hears only when you dictate.`
            : `Allowed. ${app} listens only while you dictate.`
          : access === "not-determined"
            ? "Asked the first time you dictate."
            : access === "restricted"
              ? "Your organisation's settings don't allow it."
              : `Not allowed. Turn it on for ${app} in System Settings → Privacy & Security → Microphone.`
      }
    >
      {denied && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void speechBridge()?.openMicrophoneSettings()}
        >
          Open System Settings
        </Button>
      )}
    </SettingRow>
  );
}

function PerformanceSlider({
  stop,
  disabled,
  needsDownload,
  onChange,
}: {
  stop: SpeechPerformance;
  disabled: boolean;
  needsDownload: number | undefined;
  onChange: (stop: SpeechPerformance) => void;
}) {
  const id = useId();
  const helpId = useId();
  const index = STOPS.indexOf(stop);
  return (
    <SettingRow
      label="Responsiveness"
      htmlFor={id}
      description="How soon text appears while you speak, against how much CPU the recogniser uses."
      keywords={["performance", "speed", "cpu", "battery", "latency", "responsive", "efficient"]}
      detail={
        <div className="flex flex-col gap-1.5">
          <input
            id={id}
            type="range"
            min={0}
            max={STOPS.length - 1}
            step={1}
            value={index}
            aria-valuetext={STOP_LABELS[stop]}
            aria-describedby={helpId}
            data-testid="voice-performance"
            disabled={disabled}
            className="w-full accent-primary"
            onChange={(event) => onChange(STOPS[Number(event.target.value)] ?? "balanced")}
          />
          <div aria-hidden className="grid grid-cols-3 text-meta text-muted-foreground">
            {STOPS.map((each, i) => (
              <span
                key={each}
                className={cn(
                  i === 0 ? "text-left" : i === STOPS.length - 1 ? "text-right" : "text-center",
                  each === stop && "font-medium text-foreground",
                )}
              >
                {STOP_LABELS[each]}
              </span>
            ))}
          </div>
          <p
            id={helpId}
            className="text-meta text-muted-foreground"
            data-testid="voice-performance-help"
          >
            {STOP_HELP[stop]}
            {needsDownload === undefined
              ? ""
              : ` Needs a ${formatSize(needsDownload)} download.`}{" "}
            Accuracy is the same at every setting.
          </p>
        </div>
      }
    />
  );
}
