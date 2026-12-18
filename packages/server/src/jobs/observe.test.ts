/* oxlint-disable anti-slop/no-module-mocking -- exercise the actual safe open at its race hooks and record read offsets */
import type * as Files from "../fs/files.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  appendFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import type { OpenRace } from "../fs/files.ts";
import { observeTarget } from "./observe.ts";

const hooks = vi.hoisted(() => ({
  race: {} as OpenRace,
  offsets: [] as number[],
  scanned: undefined as (() => void) | undefined,
}));
vi.mock("../fs/files.ts", async (original) => {
  const real = await original<typeof Files>();
  return {
    ...real,
    openOutside: (...[path, , allowed, options]: Parameters<typeof real.openOutside>) =>
      real.openOutside(path, hooks.race, allowed, options).pipe(
        Effect.tap((file) =>
          Effect.gen(function* () {
            const spy = vi.spyOn(file, "read");
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                for (const call of spy.mock.calls) hooks.offsets.push(Number(call.at(-1)));
                spy.mockRestore();
                hooks.scanned?.();
              }),
            );
          }),
        ),
      ),
  };
});

const roots: string[] = [];
afterEach(() => {
  hooks.race = {};
  hooks.offsets.length = 0;
  hooks.scanned = undefined;
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fixture = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gram-marker-")));
  roots.push(root);
  const path = join(root, "out.log");
  const target = { kind: "fileContains" as const, path, marker: "READY" };
  return { root, path, request: { root, target, secrets: [] } };
};

it.live("bounds sparse file reads and still checks the tail", () =>
  Effect.gen(function* () {
    const { path, request } = fixture();
    writeFileSync(path, "");
    truncateSync(path, 32 * 1024 * 1024);
    appendFileSync(path, "READY");
    expect(yield* observeTarget(request)).toBe("matched");
    expect(hooks.offsets[0]).toBeGreaterThanOrEqual(16 * 1024 * 1024);
    expect(hooks.offsets.length).toBeLessThanOrEqual(256);
  }),
);

it.live("reuses the admitted watcher and reads only new bytes plus marker overlap", () =>
  Effect.gen(function* () {
    const { path, request } = fixture();
    writeFileSync(path, "x".repeat(65536) + "REA");
    let admits = 0;
    hooks.scanned = () => {
      hooks.scanned = undefined;
      appendFileSync(path, "D");
      appendFileSync(path, "Y");
    };
    expect(
      yield* observeTarget({
        ...request,
        baseline: "pending",
        admit: () => Effect.sync(() => ++admits),
      }),
    ).toBe("matched");
    expect(hooks.offsets).toEqual([0, 65536, 65535]);
    expect(admits).toBe(1);
  }),
);

it.live.each(["missing", "renamed"])(
  "keeps watching when the file is %s during the safe open",
  (mode) =>
    Effect.gen(function* () {
      const { path, request } = fixture();
      writeFileSync(path, "starting");
      const replace = () => {
        writeFileSync(path + ".tmp", "READY");
        renameSync(path + ".tmp", path);
      };
      hooks.race = {
        checked: async () => {
          hooks.race = {};
          if (mode === "missing") rmSync(path);
          else replace();
        },
      };
      if (mode === "missing") {
        expect(yield* observeTarget(request)).toBe("pending");
        replace();
      }
      expect(yield* observeTarget({ ...request, baseline: "pending" })).toBe("matched");
    }),
);

it.live("refuses linked files, linked parents, protected paths and mixed-case Git internals", () =>
  Effect.gen(function* () {
    const { root, path, request } = fixture();
    writeFileSync(path, "data");
    linkSync(path, path + ".link");
    mkdirSync(join(root, "dir"));
    symlinkSync(join(root, "dir"), join(root, "alias"), "junction");
    for (const name of ["out.log", "alias/done", "dir/done", ".GiT/index.lock"]) {
      const result = yield* Effect.exit(
        observeTarget({
          ...request,
          secrets: [join(root, "dir")],
          target: { ...request.target, path: name },
        }),
      );
      expect(result._tag, name).toBe("Failure");
    }
  }),
);

it.live.each(["replace", "truncate"])("resets the scan offset after %s", (mode) =>
  Effect.gen(function* () {
    const { path, request } = fixture();
    writeFileSync(path, "starting build");
    hooks.scanned = () => {
      hooks.scanned = undefined;
      if (mode === "truncate") writeFileSync(path, "READY");
      else {
        writeFileSync(path + ".new", "READY in replacement file");
        renameSync(path + ".new", path);
      }
    };
    expect(yield* observeTarget({ ...request, baseline: "pending" })).toBe("matched");
    expect(hooks.offsets).toEqual([0, 0]);
  }),
);
