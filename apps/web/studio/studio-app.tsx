import { useRef, useState, type ChangeEvent } from "react";

import { CompanionFigure } from "@/companion/companion-figure";
import { signalsOfPose } from "@/companion/companion-model";
import { skinStyle, type CompanionSkin } from "@/companion/companion-skin";
import { KitMaker } from "@/companion/maker/maker";
import { PRESETS_MAX, readPresets } from "@/companion/presets/presets";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  copyOfSkin,
  DRAFT_KEY,
  hasRoom,
  movedSkin,
  newSkin,
  presetsText,
  withoutSkin,
  withSkin,
  withSkinAfter,
} from "./studio-model";

const PRESETS_NAME = "companion-presets.json";

const download = (name: string, text: string) => {
  const link = document.createElement("a");
  link.href = `data:application/json;charset=utf-8,${encodeURIComponent(text)}`;
  link.download = name;
  link.click();
};

/**
 * The designer for the companions Gram ships. The left column is the set, in the order Gram offers
 * it; the right is the full maker for the one picked. Apply puts the maker's work into the set;
 * Save to Gram checks the set and writes `companion-presets.json`, which Gram builds in. Unsaved
 * changes are kept in this browser, so a reload keeps them.
 */
export function StudioApp({
  saved,
  savedText,
  initial,
}: {
  saved: readonly CompanionSkin[];
  savedText: string;
  initial: readonly CompanionSkin[];
}) {
  const [skins, setSkins] = useState(initial);
  const [fileText, setFileText] = useState(savedText);
  const [pickedId, setPickedId] = useState(initial[0]?.id ?? "");
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const picked = skins.find((skin) => skin.id === pickedId) ?? skins[0];
  const dirty = presetsText(skins) !== fileText;

  const commit = (next: readonly CompanionSkin[], pick?: string) => {
    setSkins(next);
    localStorage.setItem(DRAFT_KEY, presetsText(next));
    setPickedId(pick ?? next.find((skin) => skin.id === pickedId)?.id ?? next[0]?.id ?? "");
    setVersion((n) => n + 1);
  };

  const save = async () => {
    setBusy(true);
    setStatus(undefined);
    const text = presetsText(skins);
    try {
      const response = await fetch("/__studio/presets", {
        method: "POST",
        headers: { "content-type": "application/json", "x-studio": "1" },
        body: text,
      });
      const body: unknown = await response.json();
      const message =
        body !== null && typeof body === "object" && "message" in body ? body.message : undefined;
      if (response.ok) {
        setFileText(text);
        setStatus(
          `Saved ${skins.length} companions to ${PRESETS_NAME}. Commit it and Gram ships them.`,
        );
      } else setStatus(`Not saved: ${typeof message === "string" ? message : response.status}`);
    } catch {
      setStatus("Not saved: the studio server didn't answer.");
    } finally {
      setBusy(false);
    }
  };

  const bring = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (chosen === undefined) return;
    try {
      const set = readPresets(JSON.parse(await chosen.text()));
      if (set.skins.length === 0) {
        setStatus(`Nothing to import: ${set.problems.join(" ")}`);
        return;
      }
      commit(set.skins, set.skins[0]?.id);
      setStatus(
        set.problems.length === 0
          ? `Imported ${set.skins.length} companions.`
          : `Imported ${set.skins.length}; left out: ${set.problems.join(" ")}`,
      );
    } catch {
      setStatus("Nothing to import: that isn't JSON.");
    }
  };

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground" data-testid="studio">
      <header className="flex flex-wrap items-center gap-2 border-b border-edge px-4 py-2">
        <h1 className="font-heading text-title">Companion studio</h1>
        <span className="text-meta text-muted-foreground" data-testid="studio-count">
          {skins.length} of {PRESETS_MAX}
        </span>
        <span
          className="text-meta text-muted-foreground"
          data-testid="studio-dirty"
          data-dirty={dirty}
        >
          {dirty ? "Not saved to Gram" : "Saved to Gram"}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={busy || !dirty}
            data-testid="studio-save"
            onClick={() => void save()}
          >
            Save to Gram
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!dirty}
            data-testid="studio-revert"
            onClick={() => {
              commit(saved, saved[0]?.id);
              setStatus("Back to what Gram ships.");
            }}
          >
            Revert
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="studio-export"
            onClick={() => download(PRESETS_NAME, presetsText(skins))}
          >
            Export file
          </Button>
          <Button
            size="sm"
            variant="outline"
            data-testid="studio-import"
            onClick={() => file.current?.click()}
          >
            Import file…
          </Button>
          <input
            ref={file}
            type="file"
            hidden
            accept=".json"
            data-testid="studio-import-file"
            onChange={(event) => void bring(event)}
          />
        </div>
        <p
          role="status"
          className="w-full text-meta text-muted-foreground"
          data-testid="studio-status"
        >
          {status}
        </p>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside
          aria-label="Presets"
          className="flex shrink-0 flex-col gap-2 overflow-y-auto border-b border-edge p-3 md:w-64 md:border-r md:border-b-0"
        >
          <ul className="flex flex-col gap-1" data-testid="studio-list">
            {skins.map((skin) => (
              <li key={skin.id}>
                <button
                  type="button"
                  aria-current={skin.id === picked?.id}
                  data-testid={`studio-preset-${skin.id}`}
                  onClick={() => {
                    setPickedId(skin.id);
                    setVersion((n) => n + 1);
                  }}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg border px-2 py-1.5 text-left text-body outline-none focus-visible:focus-ring",
                    skin.id === picked?.id
                      ? "border-primary bg-surface-2"
                      : "border-edge hover:bg-surface-2",
                  )}
                >
                  <span aria-hidden style={skinStyle(skin)} className="grid place-items-center">
                    <CompanionFigure skin={skin} signals={signalsOfPose("idle")} size={32} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{skin.name}</span>
                </button>
              </li>
            ))}
          </ul>
          {picked !== undefined && (
            <div className="flex flex-wrap gap-1.5">
              <Button
                size="xs"
                variant="outline"
                data-testid="studio-up"
                onClick={() => commit(movedSkin(skins, picked.id, -1))}
              >
                Earlier
              </Button>
              <Button
                size="xs"
                variant="outline"
                data-testid="studio-down"
                onClick={() => commit(movedSkin(skins, picked.id, 1))}
              >
                Later
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={!hasRoom(skins)}
                data-testid="studio-duplicate"
                onClick={() => {
                  const copy = copyOfSkin(skins, picked);
                  commit(withSkinAfter(skins, picked.id, copy), copy.id);
                }}
              >
                Duplicate
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={skins.length <= 1}
                data-testid="studio-delete"
                onClick={() => commit(withoutSkin(skins, picked.id))}
              >
                Delete
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={!hasRoom(skins)}
                data-testid="studio-new"
                onClick={() => {
                  const fresh = newSkin(skins);
                  commit([...skins, fresh], fresh.id);
                }}
              >
                New
              </Button>
            </div>
          )}
        </aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4">
          {picked === undefined ? (
            <p className="text-body text-muted-foreground">No companions yet.</p>
          ) : (
            <KitMaker
              key={`${picked.id}:${version}`}
              base={picked}
              editing
              ids={{
                reserved: new Set(skins.filter((s) => s.id !== picked.id).map((s) => s.id)),
                existing: new Set(skins.map((s) => s.id)),
              }}
              saveLabel="Apply to set"
              onSave={(skin, copy) =>
                copy
                  ? commit(withSkinAfter(skins, picked.id, skin), skin.id)
                  : commit(withSkin(skins, picked.id, skin), skin.id)
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}
