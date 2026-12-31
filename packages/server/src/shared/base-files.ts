import type { HostId, WorkspaceId } from "@gram/contracts";
import * as Effect from "effect/Effect";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { NO_BASE, type SharedBase } from "./sync.ts";

/** What each machine and the control plane last agreed on, a file each under `basesDir`. */
export const baseFiles = (basesDir: string) => {
  const baseFile = (hostId: HostId, workspaceId: WorkspaceId) =>
    join(basesDir, Buffer.from(hostId).toString("hex"), `${workspaceId}.json`);

  const readBaseNoneIfUnnamed = (hostId: HostId, workspaceId: WorkspaceId) =>
    Effect.promise(async (): Promise<SharedBase> => {
      const text = await readFile(baseFile(hostId, workspaceId), "utf8").catch(() => undefined);
      if (text === undefined) return NO_BASE;
      try {
        const parsed: unknown = JSON.parse(text);
        if (typeof parsed !== "object" || parsed === null || !("files" in parsed)) return NO_BASE;
        const { files } = parsed;
        if (typeof files !== "object" || files === null) return NO_BASE;
        const paths = (key: string) => {
          const value: unknown = (parsed as Record<string, unknown>)[key];
          return Array.isArray(value)
            ? value.filter((path): path is string => typeof path === "string")
            : undefined;
        };
        const named = (key: string) => {
          const value: unknown = (parsed as Record<string, unknown>)[key];
          return typeof value === "string" ? value : undefined;
        };
        return {
          files: Object.fromEntries(
            Object.entries(files).filter(
              (pair): pair is [string, string] => typeof pair[1] === "string",
            ),
          ),
          server: named("server"),
          host: named("host"),
          remote: paths("remote"),
        };
      } catch {
        return NO_BASE;
      }
    });

  const writeBase = (hostId: HostId, workspaceId: WorkspaceId, base: SharedBase) =>
    Effect.tryPromise(async () => {
      const file = baseFile(hostId, workspaceId);
      await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
      const partial = await open(`${file}.partial`, "w", 0o600);
      try {
        await partial.writeFile(JSON.stringify(base));
        await partial.sync();
      } finally {
        await partial.close();
      }
      await rename(`${file}.partial`, file);
    });

  return { readBaseNoneIfUnnamed, writeBase };
};
