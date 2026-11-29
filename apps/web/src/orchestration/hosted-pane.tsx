import { useNavigate } from "@tanstack/react-router";
import { AppWindow, Lock, ServerOff } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/empty-state";
import { listen, useSubscription } from "@/lib/effects";
import { nextFrame } from "@/stores/frame-batch";
import {
  hostedDeviceBridge,
  type HostedDeviceBridge,
  useHostedDevice,
} from "@/desktop/use-hosted-device";
import { HostedMark } from "@/thread/machine-marker";

import { paneCovered } from "./hosted-pane-cover";
import { hostOf, type HostedRow, hostedRowsOf } from "./hosted-workspace-rows";

/** The hosted workspace a pane shows: the server's origin and the workspace's id there. */
export interface HostedPaneSearch {
  readonly origin?: string;
  readonly workspace?: string;
}

/** The row the pane's address names, as the sidebar lists it. */
export const hostedPaneRow = (
  rows: readonly HostedRow[],
  search: HostedPaneSearch,
): HostedRow | undefined =>
  rows.find((row) => row.origin === search.origin && row.id === search.workspace);

/**
 * Keeps main's view over `node`'s box while it is in the page: moved as the box moves (the
 * sidebar's width, the right panel, the window), hidden while an overlay of the page's crosses it,
 * and hidden once the page is elsewhere. Says main's refusal, if it gives one.
 */
export function useHostedPaneView(
  bridge: HostedDeviceBridge | undefined,
  node: HTMLElement | null,
  row: HostedRow | undefined,
): string | undefined {
  const [refused, setRefused] = useState<{ readonly key: string; readonly why: string }>();
  const origin = row?.origin;
  const workspace = row?.state === undefined ? row?.id : undefined;
  const key = `${origin} ${workspace}`;
  useSubscription(() => {
    const { showPane, hidePane } = bridge ?? {};
    if (showPane === undefined || node === null || origin === undefined || workspace === undefined)
      return undefined;
    let sent = "";
    let gone = false;
    let cancel: (() => void) | undefined;
    const sync = () => {
      cancel = undefined;
      const box = node.getBoundingClientRect();
      const covered = paneCovered(document, node) || box.width < 1 || box.height < 1;
      const now = covered ? "covered" : `${box.left} ${box.top} ${box.width} ${box.height}`;
      if (now === sent) return;
      sent = now;
      if (covered) return void hidePane?.();
      void showPane(origin, workspace, {
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
      }).then(
        (done) => {
          if (!gone && !done.ok) setRefused({ key: `${origin} ${workspace}`, why: done.why });
        },
        () => undefined,
      );
    };
    const soon = () => {
      cancel ??= nextFrame(sync);
    };
    sync();
    const resized = new ResizeObserver(soon);
    resized.observe(node);
    const changed = new MutationObserver(soon);
    changed.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-open", "data-closed", "hidden", "style", "data-revealed"],
    });
    const unlisten = [
      listen(window, "resize", soon),
      listen(document, "transitionend", soon, true),
      listen(document, "animationend", soon, true),
    ];
    return () => {
      gone = true;
      cancel?.();
      resized.disconnect();
      changed.disconnect();
      for (const each of unlisten) each();
      void hidePane?.();
    };
  }, [bridge, node, origin, workspace]);
  return refused?.key === key ? refused.why : undefined;
}

/**
 * A hosted server's workspace in the main pane, beside this computer's sidebar: main draws the
 * server's own view over this box, so the page knows only the names it already shows. Where the
 * view has nothing to load (signed out, the server not answering, a refusal), the app says so here.
 */
export function HostedPanePage({ search }: { search: HostedPaneSearch }) {
  const navigate = useNavigate();
  const bridge = hostedDeviceBridge();
  const { state } = useHostedDevice(bridge);
  const row = hostedPaneRow(hostedRowsOf(state), search);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const refused = useHostedPaneView(bridge, node, row);
  const toSettings = () => void navigate({ to: "/settings/hosted-servers" });
  const ownWindow = (shown: HostedRow) => {
    void bridge?.openSite?.(shown.origin, shown.id).then(
      (done) => {
        if (!done.ok) toSettings();
      },
      () => toSettings(),
    );
  };

  if (row === undefined && state === undefined && bridge !== undefined) return null;
  if (row === undefined)
    return (
      <EmptyState
        testId="hosted-pane-unknown"
        icon={ServerOff}
        title="Not on a server here"
        line="This computer isn't signed in to a server with that workspace."
        action={{ label: "Hosted servers", onClick: toSettings }}
      />
    );
  if (row.state === "signed out")
    return (
      <EmptyState
        testId="hosted-pane-signed-out"
        icon={Lock}
        title={`Signed out of ${row.server}`}
        line={`Your sign-in to ${hostOf(row.origin)} on this computer ended. Its work keeps running there.`}
        action={{
          label: "Sign in again",
          onClick: () => void bridge?.signIn(row.origin).catch(() => undefined),
        }}
      >
        <span className="text-caption">Opens your browser</span>
      </EmptyState>
    );
  if (row.state === "unreachable")
    return (
      <EmptyState
        testId="hosted-pane-unreachable"
        icon={ServerOff}
        title={`Can't reach ${row.server}`}
        line={`${hostOf(row.origin)} isn't answering. Work there keeps running; it shows here once the server answers.`}
        action={{
          label: "Retry",
          onClick: () => void bridge?.refresh(row.origin).catch(() => undefined),
        }}
      />
    );
  if (refused !== undefined)
    return (
      <EmptyState
        testId="hosted-pane-refused"
        icon={AppWindow}
        title={`${row.name} can't show here`}
        line={refused}
        action={{ label: "Open in its own window", onClick: () => ownWindow(row) }}
      />
    );
  return (
    <section
      ref={setNode}
      data-testid="hosted-pane"
      data-origin={row.origin}
      data-workspace-id={row.id}
      aria-label={`${row.name} on ${row.server}`}
      className="flex min-h-0 flex-1 items-center justify-center bg-thread"
    >
      <span className="flex items-center gap-2 text-reading text-muted-foreground">
        <HostedMark hosted={{ name: row.server }} />
        {row.name}
      </span>
    </section>
  );
}
