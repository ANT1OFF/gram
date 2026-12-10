import { useRef } from "react";

import { useExternalSync, useSubscription } from "@/lib/effects";

import type { AvatarSignals } from "./companion-model";
import { rolesOf, type CompanionSkin } from "./companion-skin";
import {
  driveRive,
  loadRiveRuntime,
  RiveError,
  startRive,
  type RiveColours,
  type RiveFailure,
  type RiveInstance,
} from "./rive-driver";
import { rivBytes } from "./skin-import";

const argbOf = (css: string): number | undefined => {
  const hex = /^#([0-9a-f]{6})$/iu.exec(css.trim());
  return hex === null ? undefined : (0xff000000 | Number.parseInt(hex[1]!, 16)) >>> 0;
};

const themeColours = (skin: CompanionSkin): RiveColours | undefined => {
  const style = getComputedStyle(document.documentElement);
  const roles = rolesOf(skin);
  const read = (role: string) => argbOf(style.getPropertyValue(`--${role}`));
  const body = read(roles.body);
  const ink = read(roles.ink);
  const accent = read(roles.accent);
  const needs = read("status-needs-mark");
  const danger = read("danger");
  return body === undefined ||
    ink === undefined ||
    accent === undefined ||
    needs === undefined ||
    danger === undefined
    ? undefined
    : { body, ink, accent, needs_mark: needs, danger };
};

/**
 * A Rive skin on a canvas, through the lite runtime loaded only now. Its `GramCompanion` view
 * model gets the state, the signals and the theme's colours, again whenever the theme changes.
 * Anything that goes wrong (no load in 1 s, a load error, still drawing 2 s into rest) calls
 * `onFail`, and the companion draws the skin's fallback instead.
 */
export default function RiveFace({
  skin,
  size,
  signals,
  onFail,
}: {
  skin: CompanionSkin;
  size: number;
  signals: AvatarSignals;
  onFail: (reason: RiveFailure) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<RiveInstance | undefined>(undefined);
  const now = useRef(signals);
  const renderer = skin.renderer.kind === "rive" ? skin.renderer : undefined;
  const asset = renderer === undefined ? undefined : skin.assets?.[renderer.file];

  useExternalSync(() => {
    now.current = signals;
    if (live.current !== undefined && renderer !== undefined)
      driveRive(live.current, renderer.stateMachine, signals, themeColours(skin));
  }, [signals, renderer, skin]);

  useSubscription(() => {
    const element = canvas.current;
    if (element === null || renderer === undefined || asset?.kind !== "riv") {
      onFail("load");
      return undefined;
    }
    let stopped = false;
    const bytes = rivBytes(asset);
    const theme = new MutationObserver(() => {
      if (live.current !== undefined)
        driveRive(live.current, renderer.stateMachine, now.current, themeColours(skin));
    });
    void startRive({
      load: loadRiveRuntime,
      canvas: element,
      buffer: bytes.slice().buffer,
      artboard: renderer.artboard,
      stateMachine: renderer.stateMachine,
      resting: () => now.current.state === "idle" && !now.current.hover && !now.current.listening,
    })
      .then(({ rive, settled }) => {
        if (stopped) {
          rive.cleanup();
          return;
        }
        live.current = rive;
        driveRive(rive, renderer.stateMachine, now.current, themeColours(skin));
        theme.observe(document.documentElement, { attributes: true });
        return settled;
      })
      .catch((error: unknown) => {
        if (stopped) return;
        onFail(error instanceof RiveError ? error.reason : "load");
      });
    return () => {
      stopped = true;
      theme.disconnect();
      live.current?.cleanup();
      live.current = undefined;
    };
  }, [renderer, asset, skin, onFail]);

  const ratio = typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
  return (
    <canvas
      ref={canvas}
      aria-hidden
      data-testid="companion-face"
      data-renderer="rive"
      data-state={signals.state}
      width={Math.round(size * ratio)}
      height={Math.round(size * ratio)}
      style={{ width: size, height: size }}
    />
  );
}
