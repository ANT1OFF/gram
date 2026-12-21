import type { CompanionGlobalKeys } from "@gram/contracts";
import { useState, type KeyboardEvent } from "react";

import { Button } from "@/components/ui/button";

import { useGlobalKeysTaken } from "./companion-global-keys";
import { useCompanion } from "./companion-store";
import { desktopCompanion } from "./desktop-companion";

const KEY_NAMES: Readonly<Record<string, string>> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backquote: "`",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

const keyName = (code: string): string | undefined => {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return KEY_NAMES[code];
};

/**
 * The accelerator a key press names, or `undefined` for a lone modifier, a key without one
 * (a global key needs Control, Alt or the command key), or one an accelerator can't spell.
 */
export function acceleratorFrom(
  event: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">,
  mac: boolean,
): string | undefined {
  const key = keyName(event.code);
  if (key === undefined || !(event.ctrlKey || event.altKey || event.metaKey)) return undefined;
  return [
    event.metaKey && (mac ? "Command" : "Super"),
    event.ctrlKey && "Control",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    key,
  ]
    .filter((part): part is string => typeof part === "string")
    .join("+");
}

const MAC_SYMBOLS: Readonly<Record<string, string>> = {
  Command: "⌘",
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
};

/** An accelerator as the keyboard shows it: symbols on macOS, words joined by `+` elsewhere. */
export const acceleratorLabel = (accelerator: string, mac: boolean): string =>
  mac
    ? accelerator
        .split("+")
        .map((part) => MAC_SYMBOLS[part] ?? part)
        .join("")
    : accelerator;

const isMacPlatform = () => desktopCompanion() !== undefined && window.gram?.platform === "darwin";

const ROWS: readonly {
  readonly name: keyof CompanionGlobalKeys;
  readonly label: string;
}[] = [
  { name: "summon", label: "Summon" },
  { name: "talk", label: "Hold to talk" },
];

/** Customize's keys from any app: each one's chord, set by pressing it, or how to bind it here. */
export function GlobalKeysField() {
  const keys = useCompanion((s) => s.globalKeys);
  const setKey = useCompanion((s) => s.setGlobalKey);
  const [capturing, setCapturing] = useState<keyof CompanionGlobalKeys | undefined>(undefined);
  const [clash, setClash] = useState<keyof CompanionGlobalKeys | undefined>(undefined);
  const taken = useGlobalKeysTaken((s) => s.taken);
  if (window.gram?.platform === "linux")
    return (
      <p data-testid="companion-keys-linux" className="text-meta text-muted-foreground">
        Keys from any app: bind <code className="font-mono">gram --companion=summon</code> and{" "}
        <code className="font-mono">--companion=talk</code> in your desktop's shortcuts.
      </p>
    );
  const mac = isMacPlatform();
  const capture = (name: keyof CompanionGlobalKeys) => (event: KeyboardEvent) => {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      setCapturing(undefined);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Backspace" || event.key === "Delete") {
      setKey(name, undefined);
      setCapturing(undefined);
      return;
    }
    const accelerator = acceleratorFrom(event, mac);
    if (accelerator === undefined) return;
    const other = ROWS.find((row) => row.name !== name && keys[row.name] === accelerator);
    if (other !== undefined) {
      setClash(name);
      return;
    }
    setClash(undefined);
    setKey(name, accelerator);
    setCapturing(undefined);
  };
  return (
    <div className="flex flex-col gap-1 text-meta">
      <span>Keys from any app</span>
      {ROWS.map(({ name, label }) => {
        const current = keys[name];
        const listening = capturing === name;
        const note =
          listening && clash === name
            ? `${ROWS.find((row) => row.name !== name)?.label ?? "Another"} has those keys`
            : !listening && current !== undefined && taken.includes(name)
              ? "Another app holds these keys"
              : undefined;
        return (
          <div key={name} className="flex flex-wrap items-center justify-between gap-x-2">
            <span className="text-muted-foreground">{label}</span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              data-testid={`companion-key-${name}`}
              aria-label={`${label}: ${listening ? "press the keys" : current === undefined ? "off" : current}. Change`}
              aria-describedby={note === undefined ? undefined : `companion-key-${name}-note`}
              onClick={() => {
                setClash(undefined);
                setCapturing(listening ? undefined : name);
              }}
              onKeyDown={listening ? capture(name) : undefined}
              onBlur={() => {
                setClash(undefined);
                setCapturing(undefined);
              }}
              className="font-mono"
            >
              {listening
                ? "Press keys…"
                : current === undefined
                  ? "Off"
                  : acceleratorLabel(current, mac)}
            </Button>
            {note !== undefined && (
              <span
                id={`companion-key-${name}-note`}
                role="status"
                data-testid={`companion-key-${name}-note`}
                className="basis-full text-right text-status-needs"
              >
                {note}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
