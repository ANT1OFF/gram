import type { Thread } from "@gram/contracts";
import { describe, expect, it, vi } from "vitest";

import { openCandidates, openedPath } from "./opened-path";

const API = "/work/api";
const WEB = "/work/trees/web-7";
const thread = {
  id: "t-1",
  checkout: { kind: "worktree", path: API, branch: "x" },
  extraCheckouts: [{ kind: "worktree", path: WEB, branch: "x", repoRoot: "/srv/Web" }],
} as unknown as Thread;
const paths = (written: string) => openCandidates(thread, written).map(({ path }) => path);

const there = ({ files = [], folders = [] }: { files?: string[]; folders?: string[] }) => ({
  fsResolve: vi.fn(async () => ({ files: files.map((path) => ({ path, resolved: path })) })),
  fsList: vi.fn(async (path: string) => {
    if (!folders.includes(path)) throw new Error("not a folder");
    return { path, entries: [] } as never;
  }),
});

describe("where a path a page names is", () => {
  it("is the thread's checkout for a plain one", () => {
    expect(paths("src/app.ts")).toEqual([`${API}/src/app.ts`]);
    expect(paths("./src/app.ts")).toEqual([`${API}/src/app.ts`]);
    expect(paths(`${WEB}/a.ts`)).toEqual([`${WEB}/a.ts`]);
    expect(paths("../a.ts")).toEqual([]);
    expect(paths("")).toEqual([]);
  });

  it("is another repository after its name, or a folder of that name in its own", () => {
    for (const before of ["web", "acme/web", "github.com/acme/web"])
      expect(paths(`${before}/src/a.ts`)).toEqual([`${WEB}/src/a.ts`, `${API}/${before}/src/a.ts`]);
    expect(paths("apps/a/b/web/a.ts")).toEqual([`${API}/apps/a/b/web/a.ts`]);
    expect(openCandidates(thread, "acme/web/")[0]).toEqual({ root: WEB, path: WEB, folder: true });
    expect(openCandidates(thread, "web/")).toEqual([
      { root: API, path: `${API}/web`, folder: true },
    ]);
  });

  it("takes the one that is there", async () => {
    const own = `${API}/web/a.ts`;
    expect((await openedPath(there({ files: [own] }), thread, "web/a.ts"))?.path).toBe(own);
    expect((await openedPath(there({}), thread, "web/a.ts"))?.path).toBe(`${WEB}/a.ts`);
  });

  it("is a folder where there is one, though no slash says so", async () => {
    const src = { root: API, path: `${API}/src`, folder: true };
    expect(await openedPath(there({ folders: [src.path] }), thread, "src")).toEqual(src);
    expect(await openedPath(there({ folders: [`${API}/web/docs`] }), thread, "web/docs")).toEqual({
      root: API,
      path: `${API}/web/docs`,
      folder: true,
    });
    expect(await openedPath(there({}), thread, "src")).toMatchObject({ folder: false });
  });

  it("is a file at the line after it", async () => {
    const files = [`${API}/src/a.ts`];
    for (const written of ["src/a.ts:3", "src/a.ts:3:14"])
      expect(await openedPath(there({ files }), thread, written)).toEqual({
        root: API,
        path: `${API}/src/a.ts`,
        folder: false,
        line: 3,
      });
  });
});
