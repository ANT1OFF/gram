import { afterEach, describe, expect, it, vi } from "vitest";

import { signalsOfPose } from "./companion-model";
import {
  driveRive,
  fireRive,
  RiveError,
  startRive,
  type RiveInstance,
  type RiveModule,
  type RiveOptions,
} from "./rive-driver";

const model = () => {
  const values = new Map<string, unknown>();
  const fired: string[] = [];
  const slot = (path: string) => ({
    get value() {
      return values.get(path);
    },
    set value(v: unknown) {
      values.set(path, v);
    },
  });
  return {
    values,
    fired,
    instance: {
      enum: slot,
      boolean: slot,
      number: slot,
      color: slot,
      trigger: (path: string) => ({ trigger: () => fired.push(path) }),
    } as unknown as NonNullable<RiveInstance["viewModelInstance"]>,
  };
};

const fakeRive = (
  behave: "load" | "error" | "hang",
  extra: Partial<{ settled: boolean; vm: RiveInstance["viewModelInstance"] }> = {},
) => {
  const seen: RiveOptions[] = [];
  const cleanup = vi.fn();
  const module: RiveModule = {
    RuntimeLoader: { setWasmUrl: () => {} },
    Rive: class {
      readonly viewModelInstance = extra.vm ?? null;
      readonly isSettled = extra.settled ?? true;
      constructor(options: RiveOptions) {
        seen.push(options);
        if (behave === "load") queueMicrotask(options.onLoad);
        if (behave === "error") queueMicrotask(() => options.onLoadError(new Error("bad")));
      }
      stateMachineInputs() {
        return [];
      }
      resizeDrawingSurfaceToCanvas() {}
      cleanup = cleanup;
    },
  };
  return { module, seen, cleanup };
};

const start = (module: RiveModule, resting = true) =>
  startRive({
    load: async () => module,
    canvas: {} as HTMLCanvasElement,
    buffer: new ArrayBuffer(8),
    artboard: undefined,
    stateMachine: "Main",
    resting: () => resting,
  });

afterEach(() => {
  vi.useRealTimers();
});

describe("the Rive spike", () => {
  it("starts settling, offline and without opening links", async () => {
    const { module, seen } = fakeRive("load");
    await start(module);
    expect(seen[0]).toMatchObject({
      enableSettling: true,
      enableRiveAssetCDN: false,
      automaticallyHandleEvents: false,
      autoBind: true,
      stateMachines: "Main",
    });
  });

  it("falls back when the file fails to load, and frees what it made", async () => {
    const { module, cleanup } = fakeRive("error");
    await expect(start(module)).rejects.toEqual(new RiveError("load"));
    expect(cleanup).toHaveBeenCalled();
  });

  it("falls back when loading takes longer than a second", async () => {
    vi.useFakeTimers();
    const { module } = fakeRive("hang");
    const started = start(module);
    const failed = expect(started).rejects.toMatchObject({ reason: "timeout" });
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
  });

  it("falls back when it keeps drawing at rest, and not while it is busy for a reason", async () => {
    vi.useFakeTimers();
    const busy = await start(fakeRive("load", { settled: false }).module);
    const failed = expect(busy.settled).rejects.toMatchObject({ reason: "busy" });
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    const working = await start(fakeRive("load", { settled: false }).module, false);
    const fine = expect(working.settled).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    await fine;
  });

  it("writes the state, signals and theme colours into the GramCompanion view model", () => {
    const vm = model();
    const rive = { viewModelInstance: vm.instance } as unknown as RiveInstance;
    driveRive(rive, "Main", signalsOfPose("working"), {
      body: 0xff111111,
      ink: 0xffeeeeee,
      accent: 0xff3366ff,
      needs_mark: 0xffffaa00,
      danger: 0xffdd2222,
    });
    expect(vm.values.get("state")).toBe("working");
    expect(vm.values.get("tool")).toBe("terminal");
    expect(vm.values.get("hover")).toBe(false);
    expect(vm.values.get("accent")).toBe(0xff3366ff);
    fireRive(rive, "Main", "blink");
    expect(vm.fired).toEqual(["blink"]);
  });

  it("drives legacy state machine inputs of the same names without a view model", () => {
    const inputs = [
      { name: "state", value: 0, fire: vi.fn() },
      { name: "hover", value: false, fire: vi.fn() },
      { name: "pop", value: false, fire: vi.fn() },
    ];
    const rive = {
      viewModelInstance: null,
      stateMachineInputs: () => inputs,
    } as unknown as RiveInstance;
    driveRive(rive, "Main", signalsOfPose("error"), undefined);
    expect(inputs[0]!.value).toBe(4);
    fireRive(rive, "Main", "pop");
    expect(inputs[2]!.fire).toHaveBeenCalled();
  });
});
