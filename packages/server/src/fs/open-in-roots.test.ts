// A file in a thread's folders is opened as the file it is when it is read, not as it was when it
// was scoped: a link to a credential file or into a secret place is refused on the open itself.
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFilePreview, readPreview } from "./files.ts";
import { openInRoots } from "./open-in-roots.ts";

const tree = Effect.acquireRelease(
  Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "gram-open-in-roots-")))),
  (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
);

const refused = { allows: Effect.succeed(false), refusal: "is outside" };

describe("a read in a thread's folders", () => {
  it.effect("an allowed outside preview still refuses native and owned Antigravity logins", () =>
    Effect.gen(function* () {
      const root = yield* tree;
      const checkout = join(root, "checkout");
      mkdirSync(checkout);
      const allowed = { allows: Effect.succeed(true), refusal: "is outside" };
      const read = (path: string) =>
        readPreview(path, [checkout], allowed, (target, opened) =>
          readFilePreview(target, 1024, opened),
        );
      const id = "0ea37110-fdb1-4452-ad53-710b00e9fc6f";
      for (const home of ["home", "data/antigravity-owned-home"]) {
        const dir = join(root, home, ".gemini", "antigravity-cli");
        mkdirSync(dir, { recursive: true });
        for (const name of [
          "antigravity-oauth-token",
          "antigravity-oauth-token-unified",
          "antigravity-oauth-token-unified-session",
          `.antigravity-oauth-token.stage-${id}.tmp`,
          `.antigravity-oauth-token-unified.stage-${id}.tmp`,
          `.antigravity-oauth-token.rollback-${id}`,
          `.rollback-${id}`,
        ]) {
          const path = join(dir, name);
          writeFileSync(path, "synthetic", { mode: 0o600 });
          expect((yield* Effect.flip(read(path))).message).toContain("may hold credentials");
        }
        for (const name of ["settings.json", "antigravity-oauth-token.md", ".rollback-notes"]) {
          const path = join(dir, name);
          writeFileSync(path, "ordinary");
          expect((yield* read(path)).content).toBe("ordinary");
        }
      }
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a plain name linked to a credential file in the checkout", () =>
    Effect.gen(function* () {
      const root = yield* tree;
      writeFileSync(join(root, ".env"), "TOKEN=synthetic");
      symlinkSync(join(root, ".env"), join(root, "notes.txt"));
      writeFileSync(join(root, "plain.md"), "# plain");
      const read = (path: string) =>
        readPreview(path, [root], refused, (target, opened) =>
          readFilePreview(target, 1024, opened),
        );
      expect((yield* read("plain.md")).content).toBe("# plain");
      // Before this change the checkout read reopened the link and returned the token.
      const error = yield* read("notes.txt").pipe(Effect.flip);
      expect(error.message).toContain("may hold credentials");
    }).pipe(Effect.scoped),
  );

  it.effect("holds a configured secret link to where it leads now", () =>
    Effect.gen(function* () {
      const root = yield* tree;
      mkdirSync(join(root, "first"));
      mkdirSync(join(root, "second"));
      writeFileSync(join(root, "second", "key.txt"), "synthetic");
      const link = join(root, "vault");
      symlinkSync(join(root, "first"), link);
      const secrets = [link];
      rmSync(link);
      symlinkSync(join(root, "second"), link);
      for (const path of [join(root, "second", "key.txt"), join(link, "key.txt")]) {
        const error = yield* Effect.scoped(openInRoots(path, [root], secrets)).pipe(Effect.flip);
        expect(error.message).toMatch(/credentials|isn't where it may be read from/);
      }
    }).pipe(Effect.scoped),
  );
});
