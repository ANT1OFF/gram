import { helperOn } from "@gram/contracts";
import { useRef, useState, type ChangeEvent } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { OLDER_SERVER, useServes } from "@/api/use-serves";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useServerSettings } from "@/settings-sync/store";
import { useThreadsStore } from "@/stores/threads";

import { skinFromParams, type CompanionSkin } from "./companion-skin";
import { KitMaker } from "./maker/maker";
import { PosePreview } from "./maker/pose-preview";
import { importSkinFile, importSkinValue, type SkinImportReport } from "./skin-import";
import { currentSkin, reservedSkinIds, riveSkinsOn, useCompanionSkins } from "./skin-store";

const CARD = "rounded-lg border border-edge bg-card p-3";

/**
 * What a person can do to the look picked (`value`): change its parts and colours in the lighter maker,
 * bring in a `.gramskin`, or describe one to the helper. A look saved here is theirs, kept in this
 * browser, and `onWear` is told which one to wear.
 */
export function SkinCustomizer({ value, onWear }: { value: string; onWear: (id: string) => void }) {
  const own = useCompanionSkins((s) => s.own);
  const hosted = useCompanionSkins((s) => s.hosted);
  const hostDefault = useCompanionSkins((s) => s.hostDefault);
  const skin = currentSkin({ own, hosted, hostDefault }, value);
  const save = useCompanionSkins((s) => s.save);
  const [making, setMaking] = useState(false);
  const [report, setReport] = useState<SkinImportReport>();
  if (making) {
    const reserved = reservedSkinIds();
    const mine = own.map((s) => s.id);
    return (
      <KitMaker
        base={skin}
        editing={own.some((s) => s.id === skin.id)}
        ids={{ reserved, existing: new Set([...reserved, ...mine]) }}
        lite
        saveLabel="Save and wear"
        onSave={(saved) => {
          save(saved);
          onWear(saved.id);
          setMaking(false);
        }}
        onCancel={() => setMaking(false)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="companion-customizer">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="companion-make"
          onClick={() => setMaking(true)}
        >
          Customize this look…
        </Button>
        <ImportButton onReport={setReport} />
      </div>
      <DescribeIt onReport={setReport} />
      {report !== undefined && (
        <ImportPreview
          report={report}
          onApply={(applied) => {
            save(applied);
            onWear(applied.id);
            setReport(undefined);
          }}
          onDiscard={() => setReport(undefined)}
        />
      )}
    </div>
  );
}

function ImportButton({ onReport }: { onReport: (report: SkinImportReport) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const rive = riveSkinsOn();
  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (picked === undefined) return;
    const bytes = new Uint8Array(await picked.arrayBuffer());
    onReport(importSkinFile({ name: picked.name, bytes }, { rive, taken: reservedSkinIds() }));
  };
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="companion-import"
        onClick={() => file.current?.click()}
      >
        Import skin…
      </Button>
      <input
        ref={file}
        type="file"
        hidden
        accept={rive ? ".gramskin,.json,.riv" : ".gramskin,.json"}
        data-testid="companion-import-file"
        onChange={(event) => void pick(event)}
      />
    </>
  );
}

function ImportPreview({
  report,
  onApply,
  onDiscard,
}: {
  report: SkinImportReport;
  onApply: (skin: CompanionSkin) => void;
  onDiscard: () => void;
}) {
  const { skin } = report;
  return (
    <div className={`${CARD} flex flex-col gap-3`} data-testid="companion-import-preview">
      <h4 className="text-body font-medium text-foreground">
        {skin === undefined ? "This skin can't be used" : `Preview: ${skin.name}`}
      </h4>
      {skin !== undefined && <PosePreview skin={skin} testPrefix="companion-import-poses" />}
      {report.problems.length > 0 && (
        <ul
          className="list-disc pl-5 text-meta text-danger"
          data-testid="companion-import-problems"
        >
          {report.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <List label="Checked" items={report.checked} testId="companion-import-checked" />
      <List label="Removed" items={report.removed} testId="companion-import-removed" />
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={skin === undefined}
          data-testid="companion-import-apply"
          onClick={() => {
            if (skin !== undefined) onApply(skin);
          }}
        >
          Apply
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="companion-import-discard"
          onClick={onDiscard}
        >
          Discard
        </Button>
      </div>
    </div>
  );
}

function List({
  label,
  items,
  testId,
}: {
  label: string;
  items: readonly string[];
  testId: string;
}) {
  if (items.length === 0) return null;
  return (
    <div data-testid={testId}>
      <p className="text-meta font-medium text-muted-foreground">{label}</p>
      <ul className="list-disc pl-5 text-meta text-muted-foreground">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function DescribeIt({ onReport }: { onReport: (report: SkinImportReport) => void }) {
  const api = useApi();
  const serves = useServes("companion.describeSkin");
  const on = useServerSettings((s) => s.settings !== undefined && helperOn(s.settings, "suggest"));
  const threadId = useThreadsStore(
    (s) =>
      Object.values(s.byId).toSorted((a, b) => b.thread.lastActivityAt - a.thread.lastActivityAt)[0]
        ?.thread.id,
  );
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();
  const why = !serves
    ? OLDER_SERVER
    : !on
      ? "Turn on the helper's suggestions to describe a companion."
      : threadId === undefined
        ? "Start a thread first: the helper works inside one."
        : undefined;
  const ask = async () => {
    if (threadId === undefined || text.trim().length < 3) return;
    setBusy(true);
    setNote(undefined);
    try {
      const described = await api.describeCompanionSkin(threadId, text.trim());
      if (described === null) setNote("The helper didn't draw anything for that.");
      else
        onReport(
          importSkinValue(skinFromParams(described), { rive: false, taken: reservedSkinIds() }),
        );
    } catch (error) {
      setNote(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-meta text-muted-foreground">
        {why ?? "Describe one: “a sleepy green blob with headphones”."}
      </p>
      <div className="flex gap-2">
        <Input
          aria-label="Describe your companion"
          data-testid="companion-describe"
          value={text}
          maxLength={400}
          disabled={why !== undefined}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void ask();
          }}
          className="min-w-0 flex-1"
        />
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={why !== undefined || text.trim().length < 3}
          pending={busy}
          pendingLabel="Drawing…"
          data-testid="companion-describe-go"
          onClick={() => void ask()}
        >
          Draw it
        </Button>
      </div>
      {note !== undefined && <p className="text-meta text-muted-foreground">{note}</p>}
    </div>
  );
}
