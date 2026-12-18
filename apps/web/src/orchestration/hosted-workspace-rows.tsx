import type { HostedDeviceView } from "@gram/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { AppWindow, EyeOff, PanelTop, ServerOff, Settings2 } from "lucide-react";
import type { KeyboardEvent } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { hostedDeviceBridge, useHostedDevice } from "@/desktop/use-hosted-device";
import { cn } from "@/lib/utils";
import { HostedMark } from "@/thread/machine-marker";
import { rowMenuKeys } from "@/thread/row-menu";
import { SEPARATOR } from "@/thread/thread-action-items";

import { ROW, ROW_TITLE, ROW_TRAIL, STOP } from "./overview-section";
import { DOT } from "./worker-row";

const SPACE_OF_A_FOLD = <span aria-hidden className="size-7 shrink-0" />;

/** A hosted server's workspace, as the sidebar lists it beside this computer's. */
export interface HostedRow {
  readonly origin: string;
  /** The server's own name for itself. */
  readonly server: string;
  readonly id: string;
  /** The server's name for the workspace. */
  readonly name: string;
  /** Why it can't be shown as it is now: its sign-in ended, or it doesn't answer. */
  readonly state?: "signed out" | "unreachable";
  /** The server's words for what failed last, for the row's hover. */
  readonly problem?: string;
  /** The server shows it in the main window's pane; else it opens in a window of its own. */
  readonly panes?: true;
}

export const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/**
 * The rows for every server whose workspaces show in the sidebar (Settings → Hosted servers → Show
 * in the sidebar, on unless turned off). A shell older than the switch says nothing of it, and
 * shows none. While a server can't be listed, its rows keep the names it gave last.
 */
export const hostedRowsOf = (view: HostedDeviceView | null | undefined): HostedRow[] =>
  (view?.servers ?? []).flatMap((server) => {
    if (server.sidebar !== true) return [];
    const workspaces = server.workspaces.length > 0 ? server.workspaces : (server.listed ?? []);
    const state =
      server.ended === true
        ? "signed out"
        : server.problem !== undefined
          ? "unreachable"
          : server.signedIn
            ? undefined
            : "signed out";
    return workspaces.map((workspace) => ({
      origin: server.origin,
      server: server.name,
      id: workspace.id,
      name: workspace.name,
      ...(state === undefined ? {} : { state }),
      ...(server.problem === undefined ? {} : { problem: server.problem }),
      ...(server.panes === true ? { panes: true as const } : {}),
    }));
  });

/** The hosted rows for this window: none outside the desktop app or with hosted features off. */
export const useHostedRows = (): HostedRow[] =>
  hostedRowsOf(useHostedDevice(hostedDeviceBridge()).state);

/** A hosted row's whole state in words: its hover, and the rail tile's name. */
export const hostedRowHover = (row: HostedRow): string =>
  [
    row.name,
    `On ${row.server} · ${hostOf(row.origin)}`,
    row.state === "signed out"
      ? "Signed out on this computer: sign in again in Settings"
      : row.state === "unreachable"
        ? `Can't reach the server${row.problem === undefined ? "" : `: ${row.problem}`}`
        : row.panes === true
          ? "Opens here, in the server's own view"
          : "Opens in its own window",
  ].join("\n");

/**
 * Opens a hosted row: in the main pane where the server shows one, else in the server's own
 * window, while it can be shown; else in Settings → Hosted servers, where it is signed in to
 * again, as is a row the window refuses. `place: "window"` asks for its own window whatever the
 * server shows.
 */
export function useOpenHostedRow(): (row: HostedRow, place?: "window") => void {
  const navigate = useNavigate();
  const bridge = hostedDeviceBridge();
  const toSettings = () => void navigate({ to: "/settings/hosted-servers" });
  return (row, place) => {
    if (row.state !== undefined) return toSettings();
    if (place === undefined && row.panes === true && bridge?.showPane !== undefined)
      return void navigate({ to: "/hosted", search: { origin: row.origin, workspace: row.id } });
    if (bridge?.openSite === undefined) return toSettings();
    void bridge.openSite(row.origin, row.id).then(
      (done) => {
        if (!done.ok) toSettings();
      },
      () => toSettings(),
    );
  };
}

/** The hosted row the main pane shows now, as `origin workspace`, if any. */
export const useHostedRowHere = (): string | undefined =>
  useRouterState({
    select: (state) => {
      if (state.location.pathname !== "/hosted") return undefined;
      const { origin, workspace } = state.location.search as Record<string, unknown>;
      return typeof origin === "string" && typeof workspace === "string"
        ? `${origin} ${workspace}`
        : undefined;
    },
  });

/** The hosted row the main pane shows now, for the title bar to name it. */
export function useHostedRowShown(): HostedRow | undefined {
  const here = useHostedRowHere();
  const rows = useHostedRows();
  return here === undefined ? undefined : rows.find((row) => `${row.origin} ${row.id}` === here);
}

/**
 * A hosted server's workspaces among this computer's, under Orchestrators: each row its name, and
 * at its edge the server's mark (its first letter), with "signed out" or the struck server glyph
 * and "unreachable" when it can't be shown. A row opens the workspace in the main pane where the
 * server shows one, else in the server's own window; one that can't be shown opens Settings →
 * Hosted servers, where it is signed in to again.
 */
export function HostedWorkspaceRows({ rows }: { rows: readonly HostedRow[] }) {
  const navigate = useNavigate();
  const bridge = hostedDeviceBridge();
  const toSettings = () => void navigate({ to: "/settings/hosted-servers" });
  const open = useOpenHostedRow();
  const here = useHostedRowHere();
  const hide = (row: HostedRow) => void bridge?.showInSidebar?.(row.origin, false);
  return rows.map((row) => (
    <ContextMenu key={`${row.origin} ${row.id}`}>
      <ContextMenuTrigger
        render={
          <div
            data-testid="overview-hosted-workspace"
            data-origin={row.origin}
            data-workspace-id={row.id}
            data-state={row.state}
            className="flex min-w-0 items-center gap-0.5 rounded-(--radius-sm)"
          />
        }
      >
        <button
          type="button"
          {...{ [STOP]: "" }}
          data-testid="overview-hosted-workspace-row"
          aria-keyshortcuts="Shift+F10"
          aria-current={here === `${row.origin} ${row.id}` ? "page" : undefined}
          aria-label={hostedRowHover(row).replaceAll("\n", ", ")}
          title={hostedRowHover(row)}
          onClick={() => open(row)}
          onKeyDown={(event: KeyboardEvent<HTMLElement>) => rowMenuKeys(event)}
          className={cn(ROW, "min-w-0 flex-1 aria-[current=page]:bg-sidebar-row-active")}
        >
          <span aria-hidden className={cn(DOT, "rounded-full bg-status-idle")} />
          <span className={cn(ROW_TITLE, "font-medium")}>{row.name}</span>
          <span className={ROW_TRAIL}>
            {row.state === "unreachable" ? (
              <>
                <ServerOff aria-hidden className="size-icon-chip shrink-0 text-foreground" />
                <span className="truncate text-foreground">unreachable</span>
              </>
            ) : (
              <>
                <HostedMark hosted={{ name: row.server }} />
                {row.state === "signed out" && <span className="truncate">signed out</span>}
              </>
            )}
          </span>
        </button>
        {SPACE_OF_A_FOLD}
      </ContextMenuTrigger>
      <ContextMenuContent data-testid="overview-hosted-workspace-menu">
        {row.panes === true && bridge?.showPane !== undefined && (
          <ContextMenuItem data-testid="overview-hosted-open" onClick={() => open(row)}>
            <PanelTop aria-hidden className="size-icon-row" />
            Open
          </ContextMenuItem>
        )}
        <ContextMenuItem
          data-testid="overview-hosted-own-window"
          onClick={() => open(row, "window")}
        >
          <AppWindow aria-hidden className="size-icon-row" />
          Open in its own window
        </ContextMenuItem>
        {SEPARATOR}
        <ContextMenuItem onClick={toSettings}>
          <Settings2 aria-hidden className="size-icon-row" />
          {row.server} in Settings
        </ContextMenuItem>
        {bridge?.showInSidebar !== undefined && (
          <ContextMenuItem data-testid="overview-hosted-hide" onClick={() => hide(row)}>
            <EyeOff aria-hidden className="size-icon-row" />
            Hide {row.server} from the sidebar
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  ));
}
