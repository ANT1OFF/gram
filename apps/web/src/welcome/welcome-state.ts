import { useEffect } from "react";
import { create } from "zustand";

import { useWorkspacesQuery } from "@/orchestration/use-orchestration";
import { useServerSettings } from "@/settings-sync/store";
import { useHasThreads } from "@/stores/thread-selectors";
import { useThreadsStore } from "@/stores/threads";
import { useHostHome } from "@/embed/store";

/**
 * Whether this app session shows the first-run screen; decided once, when settings first load, so
 * picking a repository that happens to mark it seen can't close it under the user.
 */
export const useWelcome = create<{
  open: boolean | undefined;
  /** Whether the first-run screen is drawn now, which says the launch problems it covers. */
  onScreen: boolean;
}>()(() => ({ open: undefined, onScreen: false }));

/** Whether the first-run screen is on screen now, so the banner leaves it what it already says. */
export const useWelcomeShowing = (): boolean => useWelcome((s) => s.onScreen);

/** Whether the first-run screen shows: a first run, while no workspace exists. */
export function useFirstRun(): boolean {
  const settings = useServerSettings((s) => s.settings);
  const open = useWelcome((s) => s.open);
  const { workspaces, settled } = useWorkspacesQuery();
  useEffect(() => {
    if (!settings || useWelcome.getState().open !== undefined) return;
    useWelcome.setState({ open: !settings.onboarding.welcomeSeen });
  }, [settings]);
  const hostHome = useHostHome();
  return !hostHome && open === true && settled && workspaces.length === 0;
}

/**
 * Before any setup: the first run, with no thread yet. What only means something once there is
 * work (pull requests, usage, what needs you) stays away, so the welcome is the one thing to look
 * at.
 *
 * "No thread yet" waits for the first thread snapshot. Until then there are no threads only
 * because none have loaded, and saying "before setup" then would hide what it guards (the companion
 * button, the usage meter) between the shell's first frame and the snapshot, as the app boots.
 */
export function useBeforeSetup(): boolean {
  const firstRun = useFirstRun();
  const hasThreads = useHasThreads();
  const threadsLoaded = useThreadsStore((s) => s.ready);
  return firstRun && threadsLoaded && !hasThreads;
}
