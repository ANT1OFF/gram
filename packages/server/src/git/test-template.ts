import { afterAll } from "@effect/vitest";
import { cpSync } from "node:fs";
import { basename, join } from "node:path";
import { makeRepo, removeDir, tempDir } from "./test-repo.ts";

/** Build a repository once per file. Every copy owns its refs, index and objects. */
export const copyRepo = (build: (root: string) => string) => {
  let template: { root: string; repo: string } | undefined;
  afterAll(() => {
    if (template) removeDir(template.root);
    template = undefined;
  });
  return (dir: string) => {
    if (!template) {
      const root = tempDir();
      try {
        template = { root, repo: build(root) };
      } catch (error) {
        removeDir(root);
        throw error;
      }
    }
    const repo = join(dir, basename(template.repo));
    cpSync(template.repo, repo, { recursive: true, errorOnExist: true, force: false });
    return repo;
  };
};

export const worldRepo = copyRepo(makeRepo);
