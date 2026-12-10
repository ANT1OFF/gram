import type { CopilotAccount } from "@gram/contracts";
import { ExternalLink } from "lucide-react";
import { useState } from "react";

import { useApi } from "@/api/context";
import { errorMessage, isNotImplemented } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { CopyCommandButton } from "@/launch-checks/agent-runtime-row";
import { useSubscription } from "@/lib/effects";
import { formatClockTime } from "@/lib/time";

import { ExpandableError, LONG_COPY } from "./fields";

/** Where GitHub lists the apps a person authorised, Gram's Copilot sign-in among them. */
export const GITHUB_APPLICATIONS_URL = "https://github.com/settings/applications";

/** GitHub's terms for Copilot, which the runtime Gram downloads is used under. */
export const COPILOT_TERMS_URL =
  "https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#github-copilot";

/** What the row says on a Gram server that runs no Copilot (one embedded in another app). */
export const NOT_ON_THIS_SERVER =
  "This Gram server doesn't run GitHub Copilot: Copilot runs only in Gram on your own computer.";

function useCopilotAccount() {
  const api = useApi();
  const [account, setAccount] = useState<CopilotAccount>();
  const [error, setError] = useState<string>();
  useSubscription(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        for await (const next of api.watchCopilotAccount(stop.signal)) setAccount(next);
      } catch (e) {
        if (stop.signal.aborted) return;
        setError(
          isNotImplemented(e)
            ? NOT_ON_THIS_SERVER
            : `Couldn't read Copilot's sign-in: ${errorMessage(e)}`,
        );
      }
    })();
    return () => stop.abort();
  }, [api]);
  return { account, error, setAccount };
}

function Link({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex items-center gap-1 text-foreground underline underline-offset-2"
    >
      <ExternalLink aria-hidden className="size-icon-row" />
      {children}
    </a>
  );
}

function OutsideHome({ account }: { account: CopilotAccount }) {
  const { deviceIdFile } = account;
  if (deviceIdFile === undefined) return null;
  return (
    <>
      {" "}
      Each time it runs, the runtime also keeps, in your own home folder, a device id shared with
      GitHub&apos;s other developer tools (
      <code className="font-mono break-all">{deviceIdFile}</code>).
    </>
  );
}

function KnownLimits() {
  return (
    <ul
      {...{ [LONG_COPY]: "known limits" }}
      className="list-disc ps-5 text-meta text-muted-foreground"
      data-testid="copilot-known-limits"
    >
      <li>
        Copilot runs only in Gram on this computer: not on joined machines, and not on Windows. It
        runs plain threads only, never an orchestrator, a worker or a memory update.
      </li>
      <li>
        In a Copilot thread <code className="font-mono">gh</code> isn&apos;t available, and commands
        run in bash without your shell profile. <code className="font-mono">git</code> uses your own
        credential helpers, so a <code className="font-mono">git push</code> you approve pushes as
        you.
      </li>
      <li>
        Copilot reads instruction files as text, from the thread&apos;s folder and its
        repository&apos;s root: AGENTS.md, CLAUDE.md, GEMINI.md, .claude/CLAUDE.md,
        .github/copilot-instructions.md and .github/instructions/. Nothing in the folder runs by
        itself.
      </li>
      <li>
        Signing out deletes the sign-in and Copilot&apos;s record of who you are; your threads&apos;
        history and Copilot&apos;s logs stay. GitHub keeps the authorisation until you revoke it in{" "}
        <Link href={GITHUB_APPLICATIONS_URL}>GitHub&apos;s settings, under Applications</Link>.
      </li>
    </ul>
  );
}

/**
 * Settings → Agents → GitHub Copilot: the sign-in Gram's own Copilot runs on, made here with a
 * device code and kept in Gram's Copilot home, never the person's `gh` login or a token in their
 * environment. Says what a first sign-in downloads, where the sign-in is kept and what reads it.
 */
export function CopilotSignIn() {
  const api = useApi();
  const { account, error: watchError, setAccount } = useCopilotAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [signedOut, setSignedOut] = useState(false);

  const act = async (what: string, run: () => Promise<CopilotAccount>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setAccount(await run());
    } catch (e) {
      setError(`Couldn't ${what}: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  if (account === undefined)
    return watchError === undefined ? (
      <p className="text-muted-foreground">Checking…</p>
    ) : watchError === NOT_ON_THIS_SERVER ? (
      <p className="text-muted-foreground" data-testid="copilot-not-here">
        {watchError}
      </p>
    ) : (
      <ExpandableError message={watchError} />
    );

  const { phase, runtime, credentialFile } = account;
  const cancel = (
    <Button
      size="xs"
      variant="ghost"
      disabled={busy}
      onClick={() => void act("cancel", () => api.copilotCancelSignIn())}
    >
      Cancel
    </Button>
  );

  return (
    <div className="flex flex-col gap-2" data-testid="copilot-sign-in" data-phase={phase.state}>
      {phase.state === "signedOut" && runtime === "unsupported" && (
        <p className="text-muted-foreground">
          GitHub Copilot doesn&apos;t run on this computer in Gram yet. On Windows, Gram can&apos;t
          yet keep your GitHub CLI sign-in from it.
        </p>
      )}
      {phase.state === "signedOut" && runtime !== "unsupported" && (
        <>
          <p {...{ [LONG_COPY]: "consent" }} className="text-muted-foreground">
            Gram runs Copilot on a runtime of its own, signed in here with your GitHub account. It
            never uses your <code className="font-mono">gh</code> login, a token in your environment
            or a <code className="font-mono">copilot</code> you installed.
            <OutsideHome account={account} />
          </p>
          {runtime === "download" && (
            <p {...{ [LONG_COPY]: "legal" }} className="text-muted-foreground">
              Signing in first downloads Copilot&apos;s runtime through your own npm registry: about
              100 MB, 243 MB once unpacked. It is closed-source software from GitHub, used under{" "}
              <Link href={COPILOT_TERMS_URL}>GitHub&apos;s terms for Copilot</Link>.
            </p>
          )}
          {signedOut && (
            <p className="text-muted-foreground" data-testid="copilot-signed-out">
              Signed out: your sign-in and Copilot&apos;s record of who you are are gone, and your
              threads&apos; history and Copilot&apos;s logs stay. GitHub keeps the authorisation
              until you revoke it in{" "}
              <Link href={GITHUB_APPLICATIONS_URL}>GitHub&apos;s settings, under Applications</Link>
              .
            </p>
          )}
          <div>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setSignedOut(false);
                void act("sign in", () => api.copilotSignIn(runtime === "download"));
              }}
            >
              {runtime === "download" ? "Download and sign in" : "Sign in with GitHub"}
            </Button>
          </div>
        </>
      )}
      {(phase.state === "downloading" ||
        phase.state === "starting" ||
        phase.state === "finishing") && (
        <div className="flex min-h-7 items-center gap-2" aria-live="polite">
          <span className="text-muted-foreground">
            {phase.state === "downloading"
              ? "Downloading and checking Copilot's runtime…"
              : phase.state === "finishing"
                ? "Finishing Copilot's sign-in…"
                : "Starting Copilot's sign-in…"}
          </span>
          <span className="ms-auto">{cancel}</span>
        </div>
      )}
      {phase.state === "code" && (
        <>
          <div className="flex min-h-7 items-center gap-2">
            <span className="text-muted-foreground">Your code:</span>
            <span className="font-mono text-title font-medium" data-testid="copilot-user-code">
              {phase.userCode}
            </span>
            <CopyCommandButton command={phase.userCode} label="Copy the code" />
            <span className="ms-auto">{cancel}</span>
          </div>
          <p className="text-muted-foreground" aria-live="polite">
            Enter it at <Link href={phase.verificationUri}>{phase.verificationUri}</Link> before{" "}
            {formatClockTime(phase.expiresAt)}. This waits until you have.
          </p>
        </>
      )}
      {phase.state === "consent" && (
        <>
          <p>
            Copilot can keep your sign-in in Gram only as plain text in{" "}
            <code className="font-mono break-all">{credentialFile}</code>, readable by you alone.
            Only Gram&apos;s Copilot runtime reads it; Gram never opens it. Keep it there?
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy}
              onClick={() => void act("answer", () => api.copilotConsent(true))}
            >
              Keep it in that file
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void act("answer", () => api.copilotConsent(false))}
            >
              Don&apos;t keep it
            </Button>
          </div>
        </>
      )}
      {phase.state === "signingOut" && (
        <p className="text-muted-foreground" aria-live="polite">
          Signing out…
        </p>
      )}
      {phase.state === "signedIn" && (
        <>
          <div className="flex min-h-7 items-center gap-2">
            <span>
              Signed in as <span className="font-medium">{phase.login}</span>
            </span>
            <Button
              size="xs"
              variant="outline"
              className="ms-auto"
              disabled={busy}
              onClick={() =>
                void act("sign out", async () => {
                  const next = await api.copilotSignOut();
                  setSignedOut(next.phase.state === "signedOut");
                  return next;
                })
              }
            >
              Sign out
            </Button>
          </div>
          <p className="text-meta text-muted-foreground">
            Kept as plain text in <code className="font-mono break-all">{credentialFile}</code>,
            which only Gram&apos;s Copilot runtime reads.
            <OutsideHome account={account} />
          </p>
        </>
      )}
      {runtime !== "unsupported" && <KnownLimits />}
      {account.error !== undefined && <ExpandableError message={account.error} />}
      {error !== undefined && <ExpandableError message={error} />}
    </div>
  );
}
