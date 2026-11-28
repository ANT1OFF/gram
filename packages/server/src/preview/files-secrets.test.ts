// The preview listener serves a page's folder, never a file the deployment's secret places cover as
// they are at the request: a configured secret link pointed at a page's sibling after start-up
// keeps that sibling unreadable.
import { describe, expect, it } from "@effect/vitest";
import { PREVIEW_FILES_SEGMENT } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { emptyPreviewFolders, fileListener, grantFolder, handleFileRequest } from "./files.ts";

describe("the preview listener", () => {
  it.effect("holds a configured secret link to where it leads at each request", () =>
    Effect.gen(function* () {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "gram-preview-secrets-")));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
      );
      const page = join(dir, "mock");
      mkdirSync(page);
      mkdirSync(join(dir, "vault"));
      writeFileSync(join(page, "v1.html"), "<!doctype html>");
      writeFileSync(join(page, "notes.txt"), "synthetic");
      const link = join(dir, "secret-link");
      symlinkSync(join(dir, "vault"), link);
      const folders = emptyPreviewFolders();
      const port = yield* fileListener(handleFileRequest(folders, undefined, [link]));
      const prefix = yield* Effect.promise(() => grantFolder(folders, page));
      const get = (name: string) =>
        Effect.promise(() =>
          fetch(`http://127.0.0.1:${port}/${PREVIEW_FILES_SEGMENT}/${prefix}/${name}`).then(
            (response) => response.status,
          ),
        );
      expect(yield* get("notes.txt")).toBe(200);
      // The configured secret now leads to the page's sibling.
      rmSync(link);
      symlinkSync(join(page, "notes.txt"), link);
      expect(yield* get("notes.txt")).toBe(404);
      expect(yield* get("v1.html")).toBe(200);
    }).pipe(Effect.scoped),
  );
});
