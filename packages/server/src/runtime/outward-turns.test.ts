import { appendOutwardLog, outwardLogFor } from "@gram/agents";
import { ThreadId, TurnId } from "@gram/contracts";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { outwardResultOf, outwardTurnsAt } from "./outward-turns.ts";

const THREAD = ThreadId.make("thread-1");
const TURN = TurnId.make("turn-1");
const CUT = [{ threadId: THREAD, id: TURN }];
const NOW = 1_000_000;

const dirs: Array<string> = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const world = () => {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "gram-outward-"));
  dirs.push(dir);
  const file = nodePath.join(dir, "outward-turns.json");
  const logDir = nodePath.join(dir, "outward-log");
  return { file, logDir, boot: () => outwardTurnsAt(file, logDir, NOW) };
};

/** One run whose turn starts a push and is cut off; `during` does more before it stops. */
const cutRun = (
  w: ReturnType<typeof world>,
  opts: { readonly local?: boolean; readonly logs?: boolean | "none" } = {},
  during?: (run: ReturnType<ReturnType<typeof world>["boot"]>) => void,
) => {
  const run = w.boot();
  const log = run.logFor(THREAD)!;
  if (opts.logs !== "none") outwardLogFor(log, "claude").opened(opts.logs ?? true, NOW - 10);
  run.begin(THREAD, TURN, "claude", opts.local ?? true, NOW);
  run.toolStarted(
    THREAD,
    TURN,
    { id: "c1", input: {}, started: [{ doing: "push", branch: "feat/x" }], blind: false },
    NOW + 1,
  );
  during?.(run);
};

describe("the outward record of a cut turn", () => {
  it("covers a turn whose session logged each outward call first, on this machine", () => {
    const w = world();
    cutRun(w);
    expect(w.boot().cutTurn(THREAD, CUT)?.steps).toMatchObject([
      { doing: "push", branch: "feat/x", result: "open" },
    ]);
  });

  it("doesn't cover a turn whose session ran on another machine", () => {
    const w = world();
    cutRun(w, { local: false });
    expect(w.boot().cutTurn(THREAD, CUT)).toBeUndefined();
  });

  it("doesn't cover a turn whose session didn't log each outward call before running it", () => {
    for (const logs of [false, "none"] as const) {
      const w = world();
      cutRun(w, { logs });
      expect(w.boot().cutTurn(THREAD, CUT)).toBeUndefined();
    }
  });

  it("doesn't cover a turn Gram left running in its host when it quit", () => {
    const w = world();
    cutRun(w, {}, (run) => run.blindAll());
    expect(w.boot().cutTurn(THREAD, CUT)).toBeUndefined();
  });

  it("doesn't cover a turn whose record can't be read", () => {
    const w = world();
    cutRun(w);
    fs.writeFileSync(w.file, "{not json");
    expect(w.boot().cutTurn(THREAD, CUT)).toBeUndefined();
  });

  it("adds a call its session logged but never streamed, as started with no result", () => {
    const w = world();
    cutRun(w, {}, (run) =>
      appendOutwardLog(run.logFor(THREAD)!, {
        kind: "started",
        call: "c2",
        steps: [{ doing: "pr.open" }],
        at: NOW + 2,
      }),
    );
    expect(
      w
        .boot()
        .cutTurn(THREAD, CUT)
        ?.steps.map((step) => [step.call, step.result]),
    ).toEqual([
      ["c1", "open"],
      ["c2", "open"],
    ]);
  });

  it("never settles a step of a compound line as went through", () => {
    const w = world();
    const run = w.boot();
    outwardLogFor(run.logFor(THREAD), "claude").opened(true, NOW - 10);
    run.begin(THREAD, TURN, "claude", true, NOW);
    run.toolStarted(
      THREAD,
      TURN,
      { id: "c1", input: {}, started: [{ doing: "push", compound: true }], blind: false },
      NOW + 1,
    );
    run.toolEnded(THREAD, "c1", "done", NOW + 2);
    expect(w.boot().cutTurn(THREAD, CUT)?.steps[0]?.result).toBe("unclear");
  });

  it("drops a turn's record when it ends normally", () => {
    const w = world();
    cutRun(w, {}, (run) => run.end(THREAD, TURN));
    expect(fs.existsSync(w.file)).toBe(false);
    expect(w.boot().cutTurn(THREAD, CUT)).toBeUndefined();
  });

  it("takes a result that says the call went on in the background as no result", () => {
    expect(
      outwardResultOf({
        type: "tool-output-available",
        toolCallId: "c1",
        output: "Command was moved to the background after 120s",
      }),
    ).toBe("unclear");
    expect(
      outwardResultOf({
        type: "tool-output-available",
        toolCallId: "c1",
        output: { stdout: "", backgroundTaskId: "b7" },
      }),
    ).toBe("unclear");
    expect(
      outwardResultOf({
        type: "tool-output-available",
        toolCallId: "c1",
        output: { stdout: "ok" },
      }),
    ).toBe("done");
  });

  it("never settles a dry run as went through", () => {
    const w = world();
    const run = w.boot();
    outwardLogFor(run.logFor(THREAD), "claude").opened(true, NOW - 10);
    run.begin(THREAD, TURN, "claude", true, NOW);
    run.toolStarted(
      THREAD,
      TURN,
      { id: "c1", input: {}, started: [{ doing: "push", dryRun: true }], blind: false },
      NOW + 1,
    );
    run.toolEnded(THREAD, "c1", "done", NOW + 2);
    expect(w.boot().cutTurn(THREAD, CUT)?.steps[0]?.result).toBe("unclear");
  });
});
