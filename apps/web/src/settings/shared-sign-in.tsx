import type { SharedMcpServerEntry, SharedSignInStarted } from "@gram/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";

import { useApi } from "@/api/context";
import type { SharedSignInClient } from "@/api/connectors/types";
import { errorMessage } from "@/api/errors";
import { openExternalUrl } from "@/api/open-external";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useMountEffect } from "@/lib/effects";

import { hasMarks, spell } from "./shared-servers-model";
import { forgetNotRevoked, keepSharedState } from "./shared-outcomes";
import { SpelledText } from "./spelled-text";

type Page = Extract<SharedSignInStarted, { url: string }>;
type NeedsClient = Extract<SharedSignInStarted, { needsClient: true }>;

const ownHost = (entry: SharedMcpServerEntry) => {
  if (entry.server.server.type !== "http") return "";
  try {
    return new URL(entry.server.server.url).host;
  } catch {
    return entry.server.server.url;
  }
};

function HostWarnings({ at, own }: { at: string; own: string }) {
  const host = at.split("/")[0] ?? at;
  const marked = hasMarks(spell(at));
  const foreign = host.split(".").some((label) => label.toLowerCase().startsWith("xn--"));
  return (
    <>
      {host !== own && (
        <p className="text-muted-foreground">
          That isn&rsquo;t {own} itself. Go on only if you expect to sign in at{" "}
          <span className="font-mono [overflow-wrap:anywhere]">
            <SpelledText pieces={spell(at)} />
          </span>
          .
        </p>
      )}
      {(marked || foreign) && (
        <p className="text-status-needs" data-testid="shared-sign-in-lookalike">
          {marked
            ? "That host has characters outside plain ASCII, marked here by code point: some look like others."
            : "That host is written in another script (its xn-- form is shown): it may look like a host you know. Check it before you go on."}
        </p>
      )}
    </>
  );
}

/**
 * Gram's sign-in to a confirmed server, under its row: it finds where the server signs in and
 * names that host before the browser opens, then waits for the person to come back. Where the
 * server lets Gram register no client, it says where to register one and takes its client ID and
 * secret, for that issuer alone.
 */
export function SharedSignIn({
  entry,
  onDone,
}: {
  entry: SharedMcpServerEntry;
  onDone: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const server = entry.server;
  const [started, setStarted] = useState<SharedSignInStarted | undefined>();
  const start = useMutation({
    gcTime: 0,
    mutationFn: (client?: SharedSignInClient) => api.signInSharedConnector(server, client),
    onSuccess: setStarted,
  });
  const finish = useMutation({
    mutationFn: (attemptId: string) => api.finishSharedSignIn(attemptId),
    onSuccess: (state) => {
      keepSharedState(queryClient, state);
      forgetNotRevoked(queryClient, server.name);
      onDone();
    },
  });
  useMountEffect(() => start.mutate(undefined));

  const openPage = (page: Page) => {
    void openExternalUrl(api, page.url);
    if (!finish.isPending) finish.mutate(page.attemptId);
  };
  const error = start.error ?? finish.error;
  const cancel = (
    <Button size="sm" variant="ghost" onClick={onDone}>
      {finish.isPending ? "Stop waiting" : "Cancel"}
    </Button>
  );

  return (
    <div
      role="group"
      aria-label={`Sign in to ${server.name}`}
      data-testid="shared-sign-in"
      className="flex flex-col gap-2 rounded-md border border-border p-2 text-meta"
    >
      {started === undefined ? (
        start.isPending && (
          <p className="text-muted-foreground">Finding where {server.name} signs in…</p>
        )
      ) : "needsClient" in started ? (
        <ClientForm
          entry={entry}
          asked={started}
          busy={start.isPending}
          cancel={cancel}
          onSubmit={(client) => start.mutate(client)}
        />
      ) : (
        <PageStep
          entry={entry}
          page={started}
          waiting={finish.isPending}
          cancel={cancel}
          onOpen={() => openPage(started)}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-destructive">
          {errorMessage(error)}
        </p>
      )}
      {(started === undefined || error !== null) && (
        <div className="flex flex-wrap gap-2">
          {error !== null && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                finish.reset();
                setStarted(undefined);
                start.mutate(undefined);
              }}
            >
              Try again
            </Button>
          )}
          {cancel}
        </div>
      )}
    </div>
  );
}

function PageStep({
  entry,
  page,
  waiting,
  cancel,
  onOpen,
}: {
  entry: SharedMcpServerEntry;
  page: Page;
  waiting: boolean;
  cancel: ReactNode;
  onOpen: () => void;
}) {
  const server = entry.server;
  const own = ownHost(entry);
  const at = spell(page.at);
  return (
    <>
      <p>
        {server.name} signs in at{" "}
        <span className="font-mono font-medium [overflow-wrap:anywhere]">
          <SpelledText pieces={at} />
        </span>
      </p>
      <HostWarnings at={page.at} own={own} />
      {waiting && (
        <p className="text-muted-foreground">
          Finish signing in in your browser; Gram waits up to 10 minutes. Finishing there signs Gram
          in even if you stop waiting here.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={waiting ? "outline" : "default"} onClick={onOpen}>
          <ExternalLink aria-hidden />
          {waiting ? "Open the page again" : "Open sign-in page"}
        </Button>
        {cancel}
      </div>
    </>
  );
}

function ClientForm({
  entry,
  asked,
  busy,
  cancel,
  onSubmit,
}: {
  entry: SharedMcpServerEntry;
  asked: NeedsClient;
  busy: boolean;
  cancel: ReactNode;
  onSubmit: (client: SharedSignInClient) => void;
}) {
  const [id, setId] = useState("");
  const secretField = useRef<HTMLInputElement>(null);
  const at = spell(asked.at);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (id.trim() === "") return;
    const secret = secretField.current?.value.trim() ?? "";
    if (secretField.current !== null) secretField.current.value = "";
    onSubmit({
      id: id.trim(),
      issuer: asked.issuer,
      ...(secret === "" ? {} : { secret }),
    });
  };
  return (
    <form
      aria-label={`Client for ${entry.server.name}`}
      className="flex flex-col gap-2"
      onSubmit={submit}
    >
      {asked.changedFrom !== undefined && asked.changedFrom !== asked.at && (
        <p className="text-status-needs">
          {entry.server.name} now signs in at{" "}
          <span className="font-mono [overflow-wrap:anywhere]">
            <SpelledText pieces={at} />
          </span>
          , not at{" "}
          <span className="font-mono [overflow-wrap:anywhere]">
            <SpelledText pieces={spell(asked.changedFrom)} />
          </span>{" "}
          where you registered Gram before. Gram sends that client nowhere else.
        </p>
      )}
      <p>
        <span className="font-mono font-medium [overflow-wrap:anywhere]">
          <SpelledText pieces={at} />
        </span>{" "}
        doesn&rsquo;t let Gram register itself. Register an OAuth app for Gram there, with the
        redirect address <code className="font-mono">{asked.redirectUri}</code> (any port), then
        enter its client ID, and its secret if it gave you one. Gram sends them only to the sign-in
        service at{" "}
        <span className="font-mono [overflow-wrap:anywhere]">
          <SpelledText pieces={at} />
        </span>{" "}
        and never shows the secret again.
      </p>
      <HostWarnings at={asked.at} own={ownHost(entry)} />
      <div className="flex flex-wrap gap-2">
        <Input
          aria-label="Client ID"
          placeholder="Client ID"
          className="w-56 font-mono text-meta"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
        <Input
          type="password"
          aria-label="Client secret (if any)"
          placeholder="Client secret, if any"
          className="w-56 font-mono text-meta"
          autoComplete="off"
          spellCheck={false}
          ref={secretField}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={id.trim() === ""}
          pending={busy}
          pendingLabel="Starting…"
        >
          Sign in with this client
        </Button>
        {cancel}
      </div>
    </form>
  );
}
