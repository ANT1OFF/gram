import type {
  AgentConfiguredServers,
  Project,
  SharedMcpServer,
  SharedMcpServerEntry,
  SharedMcpServerState,
} from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, LogIn, LogOut, Trash2 } from "lucide-react";
import { lazy, Suspense, useState, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";

import { ConfirmStrip } from "./confirm-strip";
import { ChangeStrip } from "./definition-change";
import { RowMenuButton, type RowAction } from "./row-menu";
import {
  credentialView,
  notGivenReasons,
  notGivenText,
  signsIn,
  valueNamesOf,
  withoutSignIn,
  withoutValueName,
  withSignIn,
  type CredentialView,
} from "./shared-credentials-model";
import { rowNotes, spell, whereSpelled } from "./shared-servers-model";
import { SpelledText } from "./spelled-text";
import { forgetNotRevoked, keepSharedState, useNotRevoked } from "./shared-outcomes";

const SharedSignIn = lazy(async () => ({
  default: (await import("./shared-sign-in")).SharedSignIn,
}));
const SharedValueStrip = lazy(async () => ({
  default: (await import("./shared-value-strip")).SharedValueStrip,
}));

type Opened =
  | { readonly kind: "value"; readonly name?: string }
  | { readonly kind: "remove-value"; readonly name: string }
  | { readonly kind: "sign-in" }
  | { readonly kind: "turn-on-sign-in" }
  | { readonly kind: "stop-sign-in" }
  | { readonly kind: "sign-out" }
  | { readonly kind: "trust"; readonly project: Project };

const TONE: Readonly<Record<CredentialView["tone"], string>> = {
  ok: "text-muted-foreground",
  needs: "text-status-needs",
  bad: "text-destructive",
};

/**
 * A confirmed row of the servers for every agent: its name and address, which agents get it, and
 * its key or sign-in: how it stands, where it isn't given and why, and the strip that adds or
 * replaces a key, signs in or out, or trusts a folder, under the row it is for.
 */
export function ConfirmedServerRow({
  entry,
  agents,
  busy,
  agentsMenu,
  removeActions,
  onSave,
}: {
  entry: SharedMcpServerEntry;
  agents: ReadonlyArray<AgentConfiguredServers>;
  busy: boolean;
  agentsMenu: ReactNode;
  removeActions: ReadonlyArray<RowAction>;
  /** Saves the list with this row as `next`; what was saved. */
  onSave: (next: SharedMcpServer) => Promise<SharedMcpServerState>;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const server = entry.server;
  const [opened, setOpened] = useState<Opened | undefined>();
  const unrevoked = useNotRevoked().find((each) => each.name === server.name)?.at;
  const view = credentialView(entry);
  const notGiven = notGivenText(entry);
  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.listProjects(),
    enabled: (entry.valuesNotFor ?? []).includes("folder-not-trusted"),
  });
  const untrusted = projects.filter((project) => project.folderTrust !== "trusted");
  const removeValue = useMutation({
    mutationFn: (name: string) => onSave(withoutValueName(server, name)),
    onSuccess: () => setOpened(undefined),
  });
  const signOut = useMutation({
    mutationFn: () => api.signOutSharedConnector(server),
    onSuccess: (state) => {
      keepSharedState(queryClient, state);
      setOpened(undefined);
    },
  });
  const stopSignIn = useMutation({
    mutationFn: () => onSave(withoutSignIn(server)),
    onSuccess: () => setOpened(undefined),
  });
  const trust = useMutation({
    mutationFn: (project: Project) => api.setFolderTrust(project.id, true),
    onSuccess: () => {
      setOpened(undefined);
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const turnOnSignIn = useMutation({
    mutationFn: () => onSave(withSignIn(server)),
    onSuccess: () => setOpened({ kind: "sign-in" }),
  });
  const open = (next: Opened) => {
    removeValue.reset();
    signOut.reset();
    stopSignIn.reset();
    trust.reset();
    turnOnSignIn.reset();
    setOpened(next);
  };

  const signedIn = signsIn(server) && entry.health !== "needs-sign-in";
  const values = entry.values ?? [];
  const written = (name: string) =>
    valueNamesOf(server).find((each) => each.toLowerCase() === name.toLowerCase()) ?? name;
  const actions: ReadonlyArray<RowAction> = [
    ...values.flatMap((value): ReadonlyArray<RowAction> => {
      const name = written(value.name);
      return [
        {
          label: value.set ? `Replace ${name}…` : `Set ${name}…`,
          icon: KeyRound,
          onSelect: () => open({ kind: "value", name }),
        },
        {
          label: `Remove ${name}…`,
          icon: Trash2,
          disabled: busy,
          onSelect: () => open({ kind: "remove-value", name }),
        },
      ];
    }),
    {
      label: server.server.type === "http" ? "Add a key…" : "Add a value…",
      icon: KeyRound,
      disabled: busy,
      onSelect: () => open({ kind: "value" }),
    },
    ...(server.server.type !== "http"
      ? []
      : signsIn(server)
        ? [
            signedIn
              ? { label: "Sign out…", icon: LogOut, onSelect: () => open({ kind: "sign-out" }) }
              : { label: "Sign in…", icon: LogIn, onSelect: () => open({ kind: "sign-in" }) },
            {
              label: "Stop signing in with OAuth…",
              icon: Trash2,
              disabled: busy,
              onSelect: () => open({ kind: "stop-sign-in" }),
            },
          ]
        : [
            {
              label: "Sign in with OAuth…",
              icon: LogIn,
              disabled: busy,
              onSelect: () => open({ kind: "turn-on-sign-in" }),
            },
          ]),
    ...removeActions,
  ];

  const step = view?.step;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-1 basis-60 flex-col">
          <span
            className={
              server.off === true
                ? "font-mono text-meta text-muted-foreground"
                : "font-mono text-meta"
            }
          >
            {server.name}
          </span>
          <span className="text-meta break-words text-muted-foreground">
            <SpelledText pieces={whereSpelled(server)} />
            {rowNotes(server, agents, entry.leftOutIn).map((note) => ` · ${note}`)}
          </span>
          {view !== undefined && (
            <span
              role="status"
              className={`text-meta ${TONE[view.tone]}`}
              data-testid="shared-server-credential"
            >
              {view.text}
              {view.at !== undefined && (
                <>
                  {" "}
                  <span className="font-mono [overflow-wrap:anywhere]">
                    <SpelledText pieces={spell(view.at)} />
                  </span>
                </>
              )}
            </span>
          )}
        </div>
        {step !== undefined && opened === undefined && (
          <Button
            size="sm"
            variant="outline"
            aria-label={`${step.label} for ${server.name}`}
            onClick={() =>
              open(
                step.kind === "sign-in" ? { kind: "sign-in" } : { kind: "value", name: step.name },
              )
            }
          >
            {step.kind === "sign-in" ? <LogIn aria-hidden /> : <KeyRound aria-hidden />}
            {step.label}
          </Button>
        )}
        {agentsMenu}
        <RowMenuButton label={`${server.name} actions`} actions={actions} />
      </div>
      {notGiven !== undefined && (
        <details className="text-meta text-muted-foreground" data-testid="shared-server-not-given">
          <summary className="cursor-pointer select-none">{notGiven}</summary>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
            {notGivenReasons(entry).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {(entry.valuesNotFor ?? []).includes("folder-not-trusted") && (
            <div className="mt-2 flex flex-col gap-1">
              {untrusted.length === 0 ? (
                <p>Every project folder here is trusted.</p>
              ) : (
                <ul aria-label="Folders not trusted" className="flex flex-col gap-1">
                  {untrusted.map((project) => (
                    <li key={project.id} className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-foreground">{project.name}</span>
                      <span className="min-w-0 break-all">{project.root}</span>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Trust ${project.name}`}
                        onClick={() => open({ kind: "trust", project })}
                      >
                        Trust…
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </details>
      )}
      {unrevoked !== undefined && (
        <p className="text-meta text-status-needs" data-testid="shared-server-not-revoked">
          Signed out here, but{" "}
          <span className="font-mono [overflow-wrap:anywhere]">
            <SpelledText pieces={spell(unrevoked)} />
          </span>{" "}
          didn&rsquo;t confirm it revoked Gram&rsquo;s access. Remove Gram from the apps your
          account there has allowed.{" "}
          <Button
            size="sm"
            variant="link"
            className="h-auto p-0 align-baseline"
            onClick={() => forgetNotRevoked(queryClient, server.name)}
          >
            Dismiss
          </Button>
        </p>
      )}
      {opened?.kind === "turn-on-sign-in" && (
        <ChangeStrip
          label={`Sign in to ${server.name} with OAuth`}
          message={`Sign in to ${server.name} with OAuth? Gram saves it as below, and no agent gets ${server.name} until you have signed in. To undo, choose Stop signing in with OAuth from its menu.`}
          current={server}
          next={withSignIn(server)}
          confirm="Save and sign in"
          busy={busy || turnOnSignIn.isPending}
          error={turnOnSignIn.error}
          onConfirm={() => turnOnSignIn.mutate()}
          onKeep={() => setOpened(undefined)}
        />
      )}
      {opened?.kind === "stop-sign-in" && (
        <ChangeStrip
          label={`Stop signing in to ${server.name}`}
          message={`Stop signing in to ${server.name} with OAuth? Gram signs out, revoking its access where the sign-in service allows it, and saves it as below.`}
          current={server}
          next={withoutSignIn(server)}
          confirm="Stop signing in"
          busy={busy || stopSignIn.isPending}
          error={stopSignIn.error}
          onConfirm={() => stopSignIn.mutate()}
          onKeep={() => setOpened(undefined)}
        />
      )}
      {opened?.kind === "remove-value" && (
        <ChangeStrip
          label={`Remove ${opened.name} from ${server.name}`}
          message={`Stop giving ${server.name} ${opened.name}? Gram forgets its value and saves ${server.name} as below.`}
          current={server}
          next={withoutValueName(server, opened.name)}
          confirm={`Remove ${opened.name}`}
          busy={busy || removeValue.isPending}
          error={removeValue.error}
          onConfirm={() => removeValue.mutate(opened.name)}
          onKeep={() => setOpened(undefined)}
        />
      )}
      <Suspense>
        {opened?.kind === "value" && (
          <SharedValueStrip
            entry={entry}
            name={opened.name}
            onSave={onSave}
            onDone={() => setOpened(undefined)}
          />
        )}
        {opened?.kind === "sign-in" && signsIn(server) && (
          <SharedSignIn entry={entry} onDone={() => setOpened(undefined)} />
        )}
      </Suspense>
      {opened?.kind === "sign-out" && (
        <RowStrip error={signOut.error}>
          <ConfirmStrip
            label={`Sign out of ${server.name}`}
            message={
              <>
                Sign Gram out of {server.name}? No agent gets it until you sign in again. Gram
                revokes its access at{" "}
                <span className="font-mono [overflow-wrap:anywhere]">
                  <SpelledText pieces={spell(entry.signsInAt ?? "the server")} />
                </span>{" "}
                where that server allows it; where it doesn&rsquo;t, remove Gram&rsquo;s access
                there yourself.
              </>
            }
            confirm="Sign out"
            busy={signOut.isPending}
            onConfirm={() => signOut.mutate()}
            onKeep={() => setOpened(undefined)}
          />
        </RowStrip>
      )}
      {opened?.kind === "trust" && (
        <RowStrip error={trust.error}>
          <ConfirmStrip
            label={`Trust ${opened.project.name}`}
            message={`Trust ${opened.project.name}? Its own agent settings, hooks and scripts turn on in Gram too, and programs from the shared list run there with their values.`}
            confirm="Trust folder"
            busy={trust.isPending}
            onConfirm={() => trust.mutate(opened.project)}
            onKeep={() => setOpened(undefined)}
          />
        </RowStrip>
      )}
    </div>
  );
}

function RowStrip({ error, children }: { error: Error | null; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {children}
      {error !== null && (
        <p role="alert" className="text-meta text-destructive">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}
