import type { CompanionState } from "@gram/contracts";

import { sleep } from "@/lib/sleep";

import type { AvatarSignals, AvatarTrigger } from "./companion-model";

/** How long a Rive skin has to load before the companion draws its fallback. */
export const RIVE_LOAD_MS = 1000;
/** How long a Rive skin at rest has to stop drawing before it counts as too costly. */
export const RIVE_SETTLE_MS = 2000;

/** The colours Gram passes into a Rive skin, resolved from the theme as 0xAARRGGBB. */
export type RiveColours = Readonly<
  Record<"body" | "ink" | "accent" | "needs_mark" | "danger", number>
>;

interface RiveInput {
  readonly name: string;
  value: number | boolean;
  fire(): void;
}

interface RiveViewModelInstance {
  enum(path: string): { value: string } | null;
  boolean(path: string): { value: boolean } | null;
  number(path: string): { value: number } | null;
  color(path: string): { value: number } | null;
  trigger(path: string): { trigger(): void } | null;
}

/** The part of a Rive instance the companion uses. */
export interface RiveInstance {
  readonly viewModelInstance: RiveViewModelInstance | null;
  readonly isSettled: boolean;
  stateMachineInputs(name: string): readonly RiveInput[] | undefined;
  resizeDrawingSurfaceToCanvas(): void;
  cleanup(): void;
}

/** What `new Rive(...)` is given; the fields Gram sets, the rest left to Rive's defaults. */
export interface RiveOptions {
  readonly canvas: HTMLCanvasElement;
  readonly buffer: ArrayBuffer;
  readonly artboard?: string;
  readonly stateMachines: string;
  readonly autoplay: true;
  readonly autoBind: true;
  readonly enableSettling: true;
  readonly enableRiveAssetCDN: false;
  readonly automaticallyHandleEvents: false;
  readonly onLoad: () => void;
  readonly onLoadError: (error: unknown) => void;
}

/** The lite runtime's module, as far as the companion needs it. */
export interface RiveModule {
  readonly Rive: new (options: RiveOptions) => RiveInstance;
  readonly RuntimeLoader: { setWasmUrl(url: string): void };
}

let runtime: Promise<RiveModule> | undefined;

/**
 * The lite runtime, loaded the first time a Rive skin is drawn and never before, with its WASM
 * served from Gram's own build rather than Rive's CDN. The lite runtime has no scripting, so an
 * imported file's scripts never run.
 */
export const loadRiveRuntime = (): Promise<RiveModule> =>
  (runtime ??= Promise.all([
    import("@rive-app/canvas-lite"),
    import("@rive-app/canvas-lite/rive.wasm?url"),
  ]).then(([rive, wasm]) => {
    rive.RuntimeLoader.setWasmUrl(wasm.default);
    const module: RiveModule = rive;
    return module;
  }));

const stateIndex = (state: CompanionState) =>
  ["idle", "working", "needs", "reply", "error"].indexOf(state);

/**
 * Writes the companion's state, signals and colours into a Rive skin: its `GramCompanion` view
 * model when it has one, and state machine inputs of the same names otherwise.
 */
export function driveRive(
  rive: RiveInstance,
  stateMachine: string,
  signals: AvatarSignals,
  colours: RiveColours | undefined,
): void {
  const model = rive.viewModelInstance;
  if (model !== null) {
    const state = model.enum("state");
    if (state !== null) state.value = signals.state;
    const tool = model.enum("tool");
    if (tool !== null) tool.value = signals.tool;
    const hover = model.boolean("hover");
    if (hover !== null) hover.value = signals.hover;
    const listening = model.boolean("listening");
    if (listening !== null) listening.value = signals.listening;
    if (colours !== undefined)
      for (const [name, value] of Object.entries(colours)) {
        const colour = model.color(name);
        if (colour !== null) colour.value = value;
      }
    return;
  }
  for (const input of rive.stateMachineInputs(stateMachine) ?? []) {
    if (input.name === "state") input.value = stateIndex(signals.state);
    if (input.name === "hover") input.value = signals.hover;
    if (input.name === "listening") input.value = signals.listening;
  }
}

/** Fires a one-shot cue in a Rive skin: its view model's trigger, else the input of that name. */
export function fireRive(rive: RiveInstance, stateMachine: string, trigger: AvatarTrigger): void {
  const model = rive.viewModelInstance;
  if (model !== null) {
    model.trigger(trigger)?.trigger();
    return;
  }
  rive
    .stateMachineInputs(stateMachine)
    ?.find((input) => input.name === trigger)
    ?.fire();
}

/** Why a Rive skin isn't drawn, for the note beside its fallback. */
export type RiveFailure = "load" | "timeout" | "busy";

/**
 * Starts a Rive skin on `canvas`, resolving once it draws or rejecting with why it can't: it
 * failed to load, took longer than `RIVE_LOAD_MS`, or (checked `RIVE_SETTLE_MS` later) still
 * draws while at rest, which keeps the always-visible window's GPU awake.
 */
export async function startRive({
  load,
  canvas,
  buffer,
  artboard,
  stateMachine,
  resting,
  loadMs = RIVE_LOAD_MS,
  settleMs = RIVE_SETTLE_MS,
}: {
  readonly load: () => Promise<RiveModule>;
  readonly canvas: HTMLCanvasElement;
  readonly buffer: ArrayBuffer;
  readonly artboard: string | undefined;
  readonly stateMachine: string;
  readonly resting: () => boolean;
  readonly loadMs?: number;
  readonly settleMs?: number;
}): Promise<{ readonly rive: RiveInstance; readonly settled: Promise<void> }> {
  let made: RiveInstance | undefined;
  const loaded = load().then(
    (module) =>
      new Promise<RiveInstance>((resolve, reject) => {
        made = new module.Rive({
          canvas,
          buffer,
          ...(artboard === undefined ? {} : { artboard }),
          stateMachines: stateMachine,
          autoplay: true,
          autoBind: true,
          enableSettling: true,
          enableRiveAssetCDN: false,
          automaticallyHandleEvents: false,
          onLoad: () => resolve(made!),
          onLoadError: () => reject(new RiveError("load")),
        });
      }),
  );
  const timeout = sleep(loadMs).then(() => {
    throw new RiveError("timeout");
  });
  try {
    const rive = await Promise.race([loaded, timeout]);
    rive.resizeDrawingSurfaceToCanvas();
    const settled = sleep(settleMs).then(() => {
      if (resting() && !rive.isSettled) throw new RiveError("busy");
    });
    return { rive, settled };
  } catch (error) {
    made?.cleanup();
    throw error instanceof RiveError ? error : new RiveError("load");
  }
}

/** A Rive skin that can't be drawn, and why. */
export class RiveError extends Error {
  readonly reason: RiveFailure;
  constructor(reason: RiveFailure) {
    super(
      `companion: the Rive skin ${reason === "busy" ? "kept drawing at rest" : `failed (${reason})`}`,
    );
    this.reason = reason;
  }
}
