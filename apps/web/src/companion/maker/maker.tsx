import type { CompanionKit, KitMovingPose } from "@gram/contracts";
import { useState, type CSSProperties, type ReactNode } from "react";

import { CompanionFigure } from "@/companion/companion-figure";
import { AVATAR_POSES, signalsOfPose, type AvatarPose } from "@/companion/companion-model";
import { skinStyle, type CompanionSkin } from "@/companion/companion-skin";
import { KIT_LOCKS, newSeed, randomizeKit, type KitLock } from "@/companion/kit/randomize";
import { defaultModes } from "@/companion/skin-contrast";
import { importSkinValue } from "@/companion/skin-import";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRepeatingTimeout } from "@/lib/timers";
import { cn } from "@/lib/utils";
import { copyText } from "@/settings/copy-text";

import { draftOf, gramskinOf, skinOfDraft, type KitDraft } from "./draft";
import { MotionEditor } from "./maker-motion";
import { ColourMatrix, PartPickers } from "./maker-parts";
import { POSE_WORDS, PosePreview } from "./pose-preview";

const CARD = "rounded-lg border border-edge bg-card p-3";

type StageMode = "app" | "light" | "dark";

const modeStyle = (mode: StageMode): CSSProperties | undefined => {
  if (mode === "app") return undefined;
  const colours = defaultModes().find((m) => m.mode === mode)?.colors;
  if (colours === undefined) return undefined;
  return Object.assign<CSSProperties, Readonly<Record<string, string>>>(
    { background: "var(--surface-1)", color: "var(--fg)" },
    {
      ...Object.fromEntries(Object.entries(colours).map(([key, value]) => [`--${key}`, value])),
      "--color-foreground": "var(--fg)",
      "--color-muted-foreground": "var(--fg-muted)",
    },
  );
};

function MakerStage({
  skin,
  pose,
  onPose,
  children,
}: {
  skin: CompanionSkin;
  pose: AvatarPose;
  onPose: (pose: AvatarPose) => void;
  children: ReactNode;
}) {
  const [take, setTake] = useState(0);
  const [mode, setMode] = useState<StageMode>("app");
  const [playing, setPlaying] = useState(false);
  useRepeatingTimeout(
    playing,
    () => 1800,
    () => onPose(AVATAR_POSES[(AVATAR_POSES.indexOf(pose) + 1) % AVATAR_POSES.length] ?? "idle"),
  );
  const signals = signalsOfPose(pose);
  return (
    <div
      className="flex flex-col gap-3"
      data-testid="companion-maker-stage"
      data-mode-preview={mode}
      data-pose={pose}
    >
      <div className="flex flex-wrap items-center justify-center gap-1">
        {AVATAR_POSES.map((p) => (
          <Button
            key={p}
            size="sm"
            variant={p === pose ? "secondary" : "ghost"}
            aria-pressed={p === pose}
            data-testid={`companion-maker-pose-${p}`}
            onClick={() => {
              onPose(p);
              setTake((t) => t + 1);
            }}
          >
            {POSE_WORDS[p]}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          size="sm"
          variant="outline"
          data-testid="companion-maker-replay"
          onClick={() => setTake((t) => t + 1)}
        >
          Replay
        </Button>
        <Button
          size="sm"
          variant="outline"
          aria-pressed={playing}
          data-testid="companion-maker-play"
          onClick={() => setPlaying((p) => !p)}
        >
          {playing ? "Stop" : "Play every pose"}
        </Button>
        {(["app", "light", "dark"] as const).map((m) => (
          <Button
            key={m}
            size="sm"
            variant={m === mode ? "secondary" : "ghost"}
            aria-pressed={m === mode}
            data-testid={`companion-maker-mode-${m}`}
            onClick={() => setMode(m)}
          >
            {m === "app" ? "App" : m === "light" ? "Light" : "Dark"}
          </Button>
        ))}
      </div>
      <div
        className="flex flex-col gap-3 rounded-lg p-3"
        style={modeStyle(mode)}
        data-testid="companion-maker-scene"
      >
        <div className="flex items-end justify-center gap-6" style={skinStyle(skin)}>
          <div key={`64-${take}`} className="companion-glass grid size-24 place-items-center">
            <CompanionFigure skin={skin} signals={signals} size={64} />
          </div>
          <div key={`40-${take}`} className="companion-glass grid size-16 place-items-center">
            <CompanionFigure skin={skin} signals={signals} size={40} />
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCodePoint(byte);
  return btoa(text);
};

const download = (skin: CompanionSkin) => {
  const link = document.createElement("a");
  link.href = `data:application/zip;base64,${toBase64(gramskinOf(skin))}`;
  link.download = `${skin.id}.gramskin`;
  link.click();
};

const LOCK_WORDS: Readonly<Record<KitLock, string>> = {
  body: "Body",
  eyes: "Eyes",
  brows: "Brows",
  mouth: "Mouth",
  accessories: "Accessories",
  colours: "Colours",
  motion: "Motion",
};

type Tab = "parts" | "colours" | "motion";

/** What a maker is told about the skins around its draft. */
export interface MakerIds {
  /** Ids no skin of the draft's may take, even to replace: Gram's, an embedder's, other presets. */
  readonly reserved: ReadonlySet<string>;
  /** Ids a saved copy may not take: every skin there is, including the one being edited. */
  readonly existing: ReadonlySet<string>;
}

/**
 * The avatar maker: any body, face, accessories, colours and motion from the kit, with a live
 * stage and all seven poses. Randomize draws from a seed and keeps what is locked; Save hands the
 * draft to whoever opened it, and Export writes it as a `.gramskin` to share. `lite` is the
 * in-app customizer: the parts and colours that matter, with no motion editor, seed or locks.
 */
export function KitMaker({
  base,
  editing,
  ids,
  lite = false,
  saveLabel = "Save and use",
  onSave,
  onCancel,
}: {
  base: CompanionSkin;
  editing: boolean;
  ids: MakerIds;
  lite?: boolean;
  saveLabel?: string;
  onSave: (skin: CompanionSkin, copy: boolean) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState<KitDraft>(() => draftOf(base, editing));
  const [seed, setSeed] = useState(() => newSeed());
  const [locks, setLocks] = useState<ReadonlySet<KitLock>>(new Set());
  const [pose, setPose] = useState<AvatarPose>("idle");
  const [motionPose, setMotionPose] = useState<KitMovingPose>("hover");
  const [tab, setTab] = useState<Tab>("parts");
  const [note, setNote] = useState<string>();
  const skin = skinOfDraft(draft);
  const report = importSkinValue(skin, { rive: false, taken: ids.reserved });
  const kit = (next: CompanionKit) => setDraft({ ...draft, kit: next });
  const keep = (copy: boolean) => {
    const target = copy
      ? { ...skin, id: `${skin.id}-copy`, name: `${skin.name} copy`.slice(0, 40) }
      : skin;
    const checked = importSkinValue(target, {
      rive: false,
      taken: copy ? ids.existing : ids.reserved,
    });
    if (checked.skin === undefined) return;
    onSave(checked.skin, copy);
  };
  const randomize = (from: string) => {
    const drawn = randomizeKit(from, skin, draft.kit, locks);
    if (drawn.renderer.kind !== "kit") return;
    setSeed(from);
    setDraft({
      ...draftOf(drawn, false),
      name: draft.name,
      intensity: draft.intensity,
      ...(draft.editing ? { editing: draft.editing } : {}),
    });
  };
  const tabs = lite ? (["parts", "colours"] as const) : (["parts", "colours", "motion"] as const);
  return (
    <div className={cn(CARD, "flex flex-col gap-3")} data-testid="companion-maker">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Name"
          data-testid="companion-maker-name"
          value={draft.name}
          maxLength={40}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          className="w-56"
        />
        <Button
          size="sm"
          variant="outline"
          data-testid="companion-maker-randomize"
          onClick={() => randomize(newSeed())}
        >
          Randomize
        </Button>
        {!lite && (
          <>
            <Input
              aria-label="Seed"
              data-testid="companion-maker-seed"
              value={seed}
              maxLength={12}
              onChange={(event) => setSeed(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                randomize(seed);
              }}
              className="w-24 font-mono"
            />
            <div role="group" aria-label="Keep when randomizing" className="flex flex-wrap gap-1">
              {KIT_LOCKS.map((lock) => (
                <Button
                  key={lock}
                  size="sm"
                  variant={locks.has(lock) ? "secondary" : "ghost"}
                  aria-pressed={locks.has(lock)}
                  data-testid={`companion-maker-lock-${lock}`}
                  onClick={() => {
                    const next = new Set(locks);
                    if (next.has(lock)) next.delete(lock);
                    else next.add(lock);
                    setLocks(next);
                  }}
                >
                  {LOCK_WORDS[lock]}
                </Button>
              ))}
            </div>
          </>
        )}
      </div>
      <MakerStage skin={skin} pose={pose} onPose={setPose}>
        {!lite && <PosePreview skin={skin} testPrefix="companion-maker-preview" />}
      </MakerStage>
      <div role="tablist" aria-label="Maker" className="flex gap-1 border-b border-edge">
        {tabs.map((t) => (
          <Button
            key={t}
            size="sm"
            role="tab"
            variant={t === tab ? "secondary" : "ghost"}
            aria-selected={t === tab}
            data-testid={`companion-maker-tab-${t}`}
            onClick={() => setTab(t)}
          >
            {t === "parts" ? "Parts" : t === "colours" ? "Colours" : "Motion"}
          </Button>
        ))}
      </div>
      {tab === "parts" && <PartPickers draft={draft} onKit={kit} lite={lite} />}
      {tab === "colours" && (
        <ColourMatrix draft={draft} onColours={(colours) => setDraft({ ...draft, colours })} />
      )}
      {tab === "motion" && !lite && (
        <MotionEditor
          kit={draft.kit}
          intensity={draft.intensity}
          pose={motionPose}
          onPose={(p) => {
            setMotionPose(p);
            setPose(p);
          }}
          onKit={(next) => {
            kit(next);
            setPose(motionPose);
          }}
          onIntensity={(intensity) => setDraft({ ...draft, intensity })}
        />
      )}
      {report.problems.length > 0 && (
        <ul className="list-disc pl-5 text-meta text-danger" data-testid="companion-maker-problems">
          {report.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={report.skin === undefined}
          data-testid="companion-maker-save"
          onClick={() => keep(false)}
        >
          {saveLabel}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={report.skin === undefined}
          data-testid="companion-maker-save-copy"
          onClick={() => keep(true)}
        >
          Save as copy
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={report.skin === undefined}
          data-testid="companion-maker-export"
          onClick={() => download(report.skin ?? skin)}
        >
          Export .gramskin
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-testid="companion-maker-copy"
          onClick={() => {
            void copyText(JSON.stringify(skin, null, 2)).then(() =>
              setNote("Copied the skin's JSON."),
            );
          }}
        >
          Copy JSON
        </Button>
        {onCancel !== undefined && (
          <Button size="sm" variant="ghost" data-testid="companion-maker-cancel" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
      {note !== undefined && <p className="text-meta text-muted-foreground">{note}</p>}
    </div>
  );
}
