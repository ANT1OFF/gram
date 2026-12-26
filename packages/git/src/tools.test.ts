import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PathProbe, Proc } from "./proc.ts";
import { markGhRouted, Tools, ToolsLive } from "./tools.ts";

/** `ghReady` with a `gh` that has no sign-in of its own, on the PATH or not, and what it ran. */
const readyWith = (installed: boolean) =>
  Effect.gen(function* () {
    const bin = mkdtempSync(join(tmpdir(), "gram-gh-"));
    if (installed) {
      writeFileSync(join(bin, "gh"), "#!/bin/sh\nexit 1\n");
      chmodSync(join(bin, "gh"), 0o755);
    }
    const ran: string[] = [];
    const ready = yield* Effect.flatMap(Tools, (tools) => tools.ghReady).pipe(
      Effect.provide(
        ToolsLive.pipe(
          Layer.provide(Layer.succeed(PathProbe, { path: Effect.succeed(bin) })),
          Layer.provide(
            Layer.succeed(Proc, {
              run: (_bin, args) => {
                ran.push(args.join(" "));
                return Effect.succeed({ status: 1, stdout: "", stderr: "", truncated: false });
              },
            }),
          ),
        ),
      ),
      Effect.ensuring(Effect.sync(() => rmSync(bin, { recursive: true, force: true }))),
    );
    return { ready, ran };
  });

describe.skipIf(process.platform === "win32")("ghReady", () => {
  it.effect("needs gh's own sign-in where nothing routes it", () =>
    Effect.gen(function* () {
      expect(yield* readyWith(true)).toEqual({ ready: false, ran: ["auth status"] });
    }),
  );

  it.effect("needs only gh behind a route that holds the credentials, and asks it nothing", () =>
    Effect.gen(function* () {
      expect(yield* readyWith(true)).toEqual({ ready: true, ran: [] });
      expect(yield* readyWith(false)).toEqual({ ready: false, ran: [] });
    }).pipe(
      (body) =>
        Effect.andThen(
          Effect.sync(() => markGhRouted(true)),
          body,
        ),
      Effect.ensuring(Effect.sync(() => markGhRouted(false))),
    ),
  );
});
