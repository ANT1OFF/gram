import type { UserWorkspaceConfig } from "vitest/config";

export declare function nodeUnits(
  root: string,
  options?: {
    include?: string[];
    fixtures?: boolean;
    isolate?: string[];
    setupFiles?: string[];
  },
): UserWorkspaceConfig[];
