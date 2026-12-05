import {
  MCP_TARGET_LABEL,
  type ClaudeAiSource,
  type ConfiguredServer,
  type McpTarget,
} from "@gram/contracts";
import { Check, CircleCheck, CircleOff, KeyRound, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CommandText } from "@/launch-checks/command-text";
import { agoText, formatMessageTime } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Spinner } from "@/motion";
import { ClaudeAiMarks } from "@/panels/connector-details";
import { isRemovable, type ConnectorMatrixRow } from "@/panels/connectors-model";

import { RowContextMenu, RowMenuButton, type RowAction } from "./row-menu";

const CLAUDE_SIGN_IN_AGAIN = "Sign in to Claude again. Run `claude /login`.";

const CELL =
  "grid min-w-0 grid-cols-[7.5rem_minmax(0,1fr)] items-start gap-x-2 @3xl/connectors:flex @3xl/connectors:flex-col @3xl/connectors:items-start @3xl/connectors:gap-1";

/** A sign-in Settings started for a server, with the page to open again while it waits. */
export interface SignIn {
  readonly url?: string;
}

/** One agent's cell in Settings → Connectors' table: the server's state there and what to do. */
export function Cell({
  target,
  row,
  busy,
  signInsUnknown,
  signIn,
  claudeAiFrom,
  connectorSignIn,
  now,
  onSignIn,
  onOpenSignIn,
  onAdd,
  onRemove,
}: {
  target: McpTarget;
  row: ConnectorMatrixRow;
  busy: boolean;
  signInsUnknown: boolean;
  signIn: SignIn | undefined;
  claudeAiFrom: ClaudeAiSource | undefined;
  connectorSignIn: boolean;
  now: number;
  onSignIn: (server: ConfiguredServer) => void;
  onOpenSignIn: (url: string) => void;
  onAdd: () => void;
  onRemove: (server: ConfiguredServer) => void;
}) {
  const label = MCP_TARGET_LABEL[target];
  const server = row.cells[target];
  const stackedLabel = (
    <span aria-hidden className="truncate leading-7 text-muted-foreground @3xl/connectors:hidden">
      {label}
    </span>
  );
  if (server === undefined) {
    return (
      <div role="cell" className={CELL}>
        {stackedLabel}
        <Button
          size="sm"
          variant="ghost"
          className="justify-self-start text-muted-foreground"
          disabled={busy}
          aria-label={`Add ${row.name} to ${label}`}
          onClick={onAdd}
        >
          Add
        </Button>
      </div>
    );
  }

  const hosted = server.scope === "claudeai";
  const threadless = hosted && claudeAiFrom !== undefined && claudeAiFrom !== "thread";
  const signInWontHelp =
    server.claudeAi?.claudeSignInRejected === true || server.claudeAi?.blocked !== undefined;
  const waiting = signIn !== undefined && server.signedIn !== true;
  const mayNeedSignIn =
    !signInWontHelp &&
    (server.signedIn === false ||
      (server.signedIn === undefined && threadless) ||
      (server.signedIn === undefined &&
        signInsUnknown &&
        !hosted &&
        server.url !== undefined &&
        !server.carriesValues));
  const signInHere = !threadless || connectorSignIn;
  const signedIn = server.signedIn === true;
  const state = server.disabled
    ? { icon: CircleOff, text: "Disabled", tone: "text-muted-foreground" }
    : server.signedIn === true
      ? { icon: CircleCheck, text: "Signed in", tone: "text-success" }
      : server.signedIn === false
        ? {
            icon: KeyRound,
            text: hosted && server.everConnected === true ? "Signed out" : "Not signed in",
            tone: "text-muted-foreground",
          }
        : threadless && server.everConnected === true
          ? { icon: Check, text: "Used before", tone: "text-muted-foreground" }
          : { icon: Check, text: "Configured", tone: "text-muted-foreground" };
  const actions: RowAction[] =
    !waiting && isRemovable(target, server)
      ? [
          {
            label: `Remove from ${label}…`,
            icon: Trash2,
            danger: true,
            disabled: busy,
            onSelect: () => onRemove(server),
          },
        ]
      : [];
  return (
    <RowContextMenu actions={actions} render={<div role="cell" className={CELL} />}>
      {stackedLabel}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @3xl/connectors:flex-col @3xl/connectors:items-start">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          {waiting ? (
            <Spinner aria-hidden className="size-icon-row shrink-0 text-muted-foreground" />
          ) : (
            <state.icon aria-hidden className={cn("size-icon-row shrink-0", state.tone)} />
          )}
          <span className={cn(!signedIn && "text-muted-foreground")}>
            {waiting ? "Waiting for sign-in…" : state.text}
          </span>
          {server.seenAt !== undefined && !waiting && (
            <span
              className="text-muted-foreground"
              title={`As a Claude thread reported it at ${formatMessageTime(Date.parse(server.seenAt))}`}
            >
              as of {agoText(server.seenAt, now)}
            </span>
          )}
          <Badge
            variant="outline"
            title={hosted ? "A claude.ai connector: it works in Claude threads only." : undefined}
          >
            {hosted ? "claude.ai" : server.scope}
          </Badge>
          <ClaudeAiMarks claudeAi={server.claudeAi} />
        </div>
        {server.claudeAi?.claudeSignInRejected === true && (
          <span className="text-muted-foreground">
            <CommandText text={CLAUDE_SIGN_IN_AGAIN} />
          </span>
        )}
        <div className="flex flex-wrap items-center gap-1 empty:hidden">
          {waiting && signIn.url !== undefined && (
            <Button size="sm" variant="ghost" onClick={() => onOpenSignIn(signIn.url!)}>
              Open page again
            </Button>
          )}
          {!waiting && mayNeedSignIn && !server.disabled && !signInHere && (
            <span className="text-muted-foreground">Open a Claude thread to sign in</span>
          )}
          {!waiting && mayNeedSignIn && !server.disabled && signInHere && (
            <Button
              size="sm"
              variant={server.signedIn === false ? "outline" : "ghost"}
              disabled={busy}
              aria-label={`Sign in to ${row.name} in ${label}`}
              onClick={() => onSignIn(server)}
            >
              Sign in
            </Button>
          )}
          <RowMenuButton label={`${row.name} in ${label} actions`} actions={actions} />
        </div>
      </div>
    </RowContextMenu>
  );
}
