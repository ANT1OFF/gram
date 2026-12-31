import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { attachmentsDir, isCaptureFile } from "../attachments/attachments.ts";
import { projectScriptsDir } from "../scripts/project-scripts.ts";
import { HOME_PROFILE_FILE, PROFILE_HOMES_DIR } from "../thread-profiles/home.ts";
import { replyFilesDir } from "./reply-folder.ts";

/** What a file being written here ends in: never sent. */
export const PART = ".part";

/** A folder the object store mirrors. */
export interface Root {
  readonly prefix: string;
  readonly dir: string;
  readonly keep: (relative: string, entry: Dirent) => boolean;
  readonly restoredAtStart: boolean;
  readonly stillForMs?: number;
  readonly deletedWithAnyOf?: (relative: string) => ReadonlyArray<string>;
}

/** Whether nothing is at `path`; false when that can't be told. */
export const isGone = (path: string) =>
  lstat(path).then(
    () => false,
    (error: unknown) =>
      typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT",
  );

/** Where `key`, one of `root`'s, or the folder of a prefix of them, is on this disk. */
export const pathOf = (root: Root, key: string) =>
  join(root.dir, ...key.slice(root.prefix.length + 1).split("/"));

const visible = (relative: string) => !relative.split("/").some((name) => name.startsWith("."));

/** The mirrored folders of a data folder, the first to be needed first. */
export const rootsOf = (dataDir: string): ReadonlyArray<Root> => [
  {
    prefix: "profile-homes",
    dir: resolve(dataDir, PROFILE_HOMES_DIR),
    keep: (relative, entry) =>
      entry.isDirectory() ? !relative.includes("/") : relative.endsWith(`/${HOME_PROFILE_FILE}`),
    restoredAtStart: true,
    deletedWithAnyOf: (relative) => [relative],
  },
  {
    prefix: "conversation-files",
    dir: replyFilesDir(dataDir),
    keep: visible,
    restoredAtStart: true,
    deletedWithAnyOf: (relative) => [`${relative.split("/")[0]}/`],
  },
  {
    prefix: "attachments",
    dir: attachmentsDir(dataDir),
    keep: (relative) =>
      !relative.startsWith("_") && !isCaptureFile(join(attachmentsDir(dataDir), relative)),
    restoredAtStart: false,
  },
  {
    prefix: "docs",
    dir: resolve(dataDir, "docs"),
    keep: (relative, entry) =>
      visible(relative) && (entry.isDirectory() || relative.endsWith(".doc")),
    restoredAtStart: true,
    deletedWithAnyOf: (relative) => [relative],
  },
  {
    prefix: "pages",
    dir: resolve(dataDir, "pages"),
    keep: visible,
    restoredAtStart: true,
    deletedWithAnyOf: (relative) => {
      const [workspace, page, version, ...rest] = relative.split("/");
      return [
        `${workspace}/${page}/`,
        ...(rest.length > 0 ? [`${workspace}/${page}/${version}/`] : []),
      ];
    },
  },
  {
    prefix: "project-scripts",
    dir: projectScriptsDir(dataDir),
    keep: (relative) => visible(relative) && /\.(?:last-good\.json|error)$/.test(relative),
    restoredAtStart: true,
    deletedWithAnyOf: (relative) => [relative],
  },
  {
    prefix: "local-checks",
    dir: resolve(dataDir, "local-checks"),
    keep: (relative) => /^[^/.][^/]*\.log(?:\.evidence(?:\/|$)|$)/.test(relative),
    restoredAtStart: true,
    stillForMs: 2 * 60_000,
    deletedWithAnyOf: (relative) => [relative.replace(/\.evidence\/.*$/, "")],
  },
];

/** The files under `root` that `keep` takes, by their path below it. */
export const walk = async (
  root: string,
  keep: (relative: string, entry: Dirent) => boolean,
): Promise<ReadonlyArray<string>> => {
  const found: Array<string> = [];
  const visit = async (dir: string, below: string): Promise<void> => {
    const entries: Array<Dirent> = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const relative = below === "" ? entry.name : `${below}/${entry.name}`;
      if (entry.name.endsWith(PART) || !keep(relative, entry)) continue;
      if (entry.isDirectory()) await visit(join(dir, entry.name), relative);
      else if (entry.isFile()) found.push(relative);
    }
  };
  await visit(root, "");
  return found;
};
