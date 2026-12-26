import {
  checkoutRoots,
  localPortUrl,
  loopbackUrl,
  previewAddress,
  previewFileFragment,
  previewFileKind,
  previewFileTarget,
  webUrl,
  type DesktopPreview,
  type PreviewState,
  type ThreadId,
} from "@gram/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CodeXml,
  ExternalLink,
  Globe,
  History,
  PictureInPicture2,
  Pin,
  Radio,
  RotateCw,
  ScanSearch,
  SquareMousePointer,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useApi } from "@/api/context";
import { useExternalSync } from "@/lib/effects";
import { openContentUrl } from "@/api/open-external";
import { Button } from "@/components/ui/button";
import { useEmbedShell } from "@/embed/store";
import { spin } from "@/motion";
import { useServerBrowser } from "@/settings/use-diagnostics";
import { useLayoutStore } from "@/stores/layout";
import { usePagePicksStore } from "@/stores/page-picks";
import { useThreadsStore } from "@/stores/threads";

import { errorMessage, isNotFound } from "@/api/errors";

import { FileQuickLook, useFileWrites } from "./files/file-quick-look";
import { showFileAt } from "./files/files-store";
import { MarkdownPreview } from "./files/markdown-preview";
import { linkedFile } from "./files/page-document";
import { PageFrame } from "./files/page-frame";
import { markdownRoot } from "@/thread/preview-files";
import { BrowserInspectionPanel } from "./browser-inspection";
import { PanelMessage } from "./panel-message";
import { showPage } from "@/pages/page-pane-store";
import { useCoveredByOverlay } from "./preview-cover";
import { AgentActivity, DriverButton, ToolButton } from "./preview-strip";
import { ServerPreview, useServerPage } from "./server-preview";
import { folderBusy } from "./preview-webrtc";

const previewBridge = (): DesktopPreview | undefined =>
  window.gram?.preview ?? window.gramMock?.shell.preview;

const unopened = (url: string): PreviewState => ({
  url,
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  error: "it can't be opened here",
});

const loads = new Map<string, { readonly id: number; readonly done: Promise<boolean> }>();

const typedSent = new Set<number>();

const load = (
  bridge: DesktopPreview,
  threadId: string,
  id: number,
  url: string,
  page: { readonly typed?: boolean; readonly webView?: string | undefined },
) => {
  const known = loads.get(threadId);
  if (known?.id === id) return known.done;
  let done: Promise<boolean>;
  if (page.typed === true && !typedSent.has(id)) {
    typedSent.add(id);
    done =
      loopbackUrl(url) === undefined
        ? (bridge.openWeb?.(threadId, url) ?? Promise.resolve(false))
        : bridge.open(threadId, url, { typed: true });
  } else if (page.webView !== undefined) {
    done = bridge.reopenWeb?.(threadId, page.webView) ?? Promise.resolve(false);
  } else {
    done = bridge.open(threadId, url);
  }
  loads.set(threadId, { id, done });
  return done;
};

/**
 * The Preview tab: the thread's local app, or any web page the user opens, drawn by the shell over
 * the placeholder below the address strip. The page is the shell's, one per thread and not this document's, so it is hidden while a
 * popup overlaps it and a message takes its place when it can't load. Where there is no shell and the
 * embedding app gave pages a frame, an HTML file is drawn here in it (`PageFrame`).
 */
export function PreviewPane({ threadId }: { threadId: ThreadId }) {
  const bridge = previewBridge();
  const page = useLayoutStore((s) => s.previewPages[threadId]);
  const framed = useEmbedShell((s) => s.pageFrame !== undefined);
  const serverBrowser = useServerBrowser();
  const server = useServerPage(threadId, bridge === undefined && serverBrowser);
  if (server !== undefined && (page === undefined || page.driven === true))
    return <ServerPreview threadId={threadId} view={server} />;
  const file = page?.file;
  if (bridge === undefined && framed && file !== undefined && previewFileKind(file) === "html")
    return <PagePreview key={page!.id} threadId={threadId} file={file} at={page!.at} />;
  return <ShellPreview threadId={threadId} bridge={bridge} />;
}

const ANSWERING_CLICK_LASTS_MS = 5_000;
let pageAsksFrom = 0;

function PagePreview({
  threadId,
  file,
  at = "",
}: {
  threadId: ThreadId;
  file: string;
  at: string | undefined;
}) {
  const api = useApi();
  const previewFile = useLayoutStore((s) => s.previewFile);
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const { count } = useFileWrites(threadId, file);
  const [reloads, setReloads] = useState(0);
  const [poppedOut, setPoppedOut] = useState(false);
  const follow = (href: string) => {
    const url = webUrl(href);
    if (url !== undefined) {
      if (Date.now() < pageAsksFrom) return;
      pageAsksFrom = Infinity;
      void openContentUrl(api, url).finally(() => {
        pageAsksFrom = Date.now() + ANSWERING_CLICK_LASTS_MS;
      });
      return;
    }
    const linked = linkedFile(href, file);
    if (linked !== undefined && previewFileKind(previewFileFragment(linked).path) !== undefined)
      previewFile(threadId, linked, { previewPane: false });
  };
  return (
    <div data-testid="preview-pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 border-b border-border p-1.5">
        <ToolButton label="Reload" disabled={false} onClick={() => setReloads((n) => n + 1)}>
          <RotateCw />
        </ToolButton>
        <span
          data-testid="preview-file"
          className="mx-1 min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground"
          title={file}
        >
          {file.slice(file.lastIndexOf("/") + 1)}
          {at.includes("#") ? at.slice(at.indexOf("#")) : ""}
        </span>
        <ToolButton
          label="Show source"
          disabled={false}
          onClick={() =>
            showFileAt(threadId, thread === undefined ? [] : checkoutRoots(thread), file)
          }
        >
          <CodeXml />
        </ToolButton>
        <ToolButton
          label="Pop out: read it in a window over the app"
          disabled={false}
          testId="preview-pop-out"
          onClick={() => setPoppedOut(true)}
        >
          <PictureInPicture2 />
        </ToolButton>
      </div>
      <PageFrame
        threadId={threadId}
        path={file}
        at={at}
        reads={`${count}:${reloads}`}
        onLink={follow}
      />
      {poppedOut && (
        <FileQuickLook threadId={threadId} path={file} onClose={() => setPoppedOut(false)} />
      )}
    </div>
  );
}

function ShellPreview({
  threadId,
  bridge,
}: {
  threadId: ThreadId;
  bridge: DesktopPreview | undefined;
}) {
  const api = useApi();
  const page = useLayoutStore((s) => s.previewPages[threadId]);
  const openPreview = useLayoutStore((s) => s.openPreview);
  const openWebPreview = useLayoutStore((s) => s.openWebPreview);
  const previewFile = useLayoutStore((s) => s.previewFile);
  const notePreviewPage = useLayoutStore((s) => s.notePreviewPage);
  const adoptPreviewPage = useLayoutStore((s) => s.adoptPreviewPage);
  const ports = useThreadsStore((s) => s.byId[threadId]?.ports);
  const thread = useThreadsStore((s) => s.byId[threadId]?.thread);
  const working = useThreadsStore((s) => folderBusy(s.byId, threadId));
  const roots = useMemo(
    () =>
      thread === undefined
        ? []
        : [...checkoutRoots(thread), ...(thread.additionalDirectories ?? [])],
    [thread],
  );
  const [state, setState] = useState<PreviewState | null>(null);
  const [draft, setDraft] = useState<string>();
  const [inspecting, setInspecting] = useState(false);
  const [refused, setRefused] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [pinError, setPinError] = useState<string>();
  const placeholder = useRef<HTMLDivElement>(null);
  const covered = useCoveredByOverlay(placeholder);

  useEffect(() => bridge?.onState(threadId, setState), [bridge, threadId]);

  const pageId = page?.id;
  const driven = page?.driven === true;
  const typed = page?.typed === true;
  const webView = page?.webView;
  useEffect(() => {
    if (bridge === undefined || pageId !== undefined) return;
    let live = true;
    void bridge.state(threadId).then((held) => {
      if (!live || held === null) return;
      loads.delete(threadId);
      const id = adoptPreviewPage(threadId, held.url, held.driver !== undefined, held.webView);
      if (id !== undefined) loads.set(threadId, { id, done: Promise.resolve(true) });
    });
    return () => {
      live = false;
    };
  }, [bridge, threadId, pageId, adoptPreviewPage]);

  const file = page?.file;
  const writes = useFileWrites(threadId, file ?? "");
  const filePreview = useQuery({
    queryKey: ["preview-file", threadId, file, pageId, writes.count],
    queryFn: () => api.previewFile(threadId, file!),
    enabled: file !== undefined,
    retry: false,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const [poppedOut, setPoppedOut] = useState(false);
  const written =
    file !== undefined && previewFileKind(file) === "markdown" ? writes.content : undefined;
  const gone = filePreview.isError && isNotFound(filePreview.error);
  const markdown = filePreview.data?.kind === "markdown" ? filePreview.data : undefined;
  const htmlWrites = filePreview.data?.kind === "html" ? writes.count : undefined;
  const firstHtmlWrites = useRef(htmlWrites);
  useExternalSync(() => {
    if (htmlWrites === undefined || htmlWrites === firstHtmlWrites.current) return;
    firstHtmlWrites.current = htmlWrites;
    bridge?.reload(threadId);
  }, [bridge, threadId, htmlWrites]);
  const at = page?.at ?? "";
  const pageUrl =
    file === undefined
      ? page?.url
      : filePreview.data?.kind === "html"
        ? `${filePreview.data.url}${at}`
        : undefined;
  useEffect(() => {
    if (bridge === undefined || pageId === undefined || pageUrl === undefined) return;
    let live = true;
    void (async () => {
      if (driven) {
        const next = await bridge.state(threadId);
        if (live) setState(next ?? unopened(pageUrl));
        return;
      }
      const first = load(bridge, threadId, pageId, pageUrl, { typed, webView });
      let opened = await first;
      let next = opened ? await bridge.state(threadId) : null;
      if (opened && next === null) {
        if (loads.get(threadId)?.done === first) loads.delete(threadId);
        opened = await load(bridge, threadId, pageId, pageUrl, { typed, webView });
        next = opened ? await bridge.state(threadId) : null;
      }
      if (live) setState(next ?? unopened(pageUrl));
    })();
    return () => {
      live = false;
    };
  }, [bridge, threadId, pageId, pageUrl, driven, typed, webView]);

  const current = page === undefined || pageUrl === undefined ? null : state;
  useEffect(() => {
    if (file === undefined && pageId !== undefined && current !== null && !current.loading) {
      notePreviewPage(threadId, {
        id: pageId,
        url: current.url,
        ...(driven ? { driven } : {}),
        ...(current.webView === undefined ? {} : { webView: current.webView }),
      });
    }
  }, [threadId, pageId, file, current, driven, notePreviewPage]);

  const picking = usePagePicksStore((s) => s.picking[threadId] === true);
  const pickable =
    bridge?.pick !== undefined &&
    current !== null &&
    current.webView === undefined &&
    current.error === undefined &&
    markdown === undefined;
  const pick = async () => {
    if (bridge?.pick === undefined) return;
    if (picking) {
      bridge.cancelPick?.(threadId);
      return;
    }
    const store = usePagePicksStore.getState();
    store.setPicking(threadId, true);
    try {
      const picked = await bridge.pick(threadId);
      if (picked !== null) store.add(threadId, { ...picked, id: crypto.randomUUID() });
    } finally {
      usePagePicksStore.getState().setPicking(threadId, false);
    }
  };
  useEffect(() => () => bridge?.cancelPick?.(threadId), [bridge, threadId]);

  const failed = current?.error !== undefined;
  const inspectionAvailable =
    current?.browserInspection !== undefined && bridge?.inspect !== undefined;
  const inspectionVisible = inspecting && inspectionAvailable;
  const showing =
    bridge !== undefined && current !== null && !failed && !covered && !inspectionVisible;
  useLayoutEffect(() => {
    const element = placeholder.current;
    if (bridge === undefined || element === null) return;
    if (!showing) {
      bridge.setBounds(threadId, null);
      return;
    }
    const place = () => {
      const rect = element.getBoundingClientRect();
      bridge.setBounds(threadId, {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      bridge.setBounds(threadId, null);
    };
  }, [bridge, threadId, showing]);

  const go = (target: string) => {
    const typedFile = previewFileTarget(target);
    const url = typedFile === undefined ? previewAddress(target) : undefined;
    setRefused(url === undefined && typedFile === undefined);
    if (url !== undefined) openWebPreview(threadId, url);
    else if (typedFile !== undefined) previewFile(threadId, typedFile, { previewPane: true });
  };
  const board = at.includes("#") ? at.slice(at.indexOf("#")) : "";
  const shownUrl =
    file !== undefined && (current === null || current.url === pageUrl)
      ? `${file}${board}`
      : (current?.url ?? pageUrl ?? "");
  const loading =
    page !== undefined &&
    (filePreview.isFetching || (markdown === undefined && (current === null || current.loading)));
  const fileFailed = file !== undefined && filePreview.isError;
  const workspaceId = thread?.workspaceId;
  const pinnable =
    file !== undefined && filePreview.data?.kind === "html" && workspaceId !== undefined;
  const pin = async () => {
    if (file === undefined || workspaceId === undefined) return;
    setPinning(true);
    setPinError(undefined);
    try {
      const pinned = await api.pinPage(threadId, file);
      showPage(workspaceId, pinned.id);
    } catch (error) {
      setPinError(errorMessage(error).replace(/^InvalidState: /, ""));
    } finally {
      setPinning(false);
    }
  };

  return (
    <div data-testid="preview-pane" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-0.5 border-b border-border p-1.5">
        <ToolButton
          label="Back"
          disabled={current?.canGoBack !== true}
          onClick={() => bridge?.back(threadId)}
        >
          <ArrowLeft />
        </ToolButton>
        <ToolButton
          label="Forward"
          disabled={current?.canGoForward !== true}
          onClick={() => bridge?.forward(threadId)}
        >
          <ArrowRight />
        </ToolButton>
        <ToolButton
          label="Reload"
          disabled={current === null && markdown === undefined}
          onClick={() =>
            markdown === undefined ? bridge?.reload(threadId) : void filePreview.refetch()
          }
        >
          <RotateCw ref={loading ? spin : undefined} />
        </ToolButton>
        <form
          className="mx-1 min-w-0 flex-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft !== undefined) go(draft);
            setDraft(undefined);
          }}
        >
          <input
            data-testid="preview-address"
            aria-label="Preview address"
            placeholder="localhost:3000, a web address or a file path"
            spellCheck={false}
            title={current?.title || undefined}
            value={draft ?? shownUrl}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              setDraft(event.target.value);
              setRefused(false);
            }}
            onBlur={() => setDraft(undefined)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || draft === undefined) return;
              event.stopPropagation();
              setDraft(undefined);
            }}
            className="h-7 w-full rounded-md border border-input bg-transparent px-2 font-mono text-meta outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </form>
        {bridge?.pick !== undefined && (
          <ToolButton
            label={
              picking
                ? "Stop picking (Esc)"
                : pickable
                  ? "Pick an element to add to your message"
                  : "Picking works on your local pages only"
            }
            disabled={!picking && !pickable}
            pressed={picking}
            testId="preview-pick"
            onClick={() => void pick()}
          >
            <SquareMousePointer />
          </ToolButton>
        )}
        {bridge?.setWebRtc !== undefined &&
          current !== null &&
          (current.webRtc === true || current.webRtcOffered === true) && (
            <ToolButton
              label={
                current.webRtc === true
                  ? "Turn WebRTC off for this page"
                  : working
                    ? "WebRTC stays off while an agent works in this folder"
                    : "Let this address use WebRTC: it reloads, and anything served here gets it, including code any agent working in this folder writes and processes one left running. It ends when an agent here next starts a turn."
              }
              disabled={current.webRtc !== true && working}
              pressed={current.webRtc === true}
              testId="preview-webrtc"
              onClick={() => void bridge.setWebRtc?.(threadId, current.webRtc !== true)}
            >
              <Radio />
            </ToolButton>
          )}
        <ToolButton
          label={
            inspecting
              ? "Close browser inspection"
              : !inspectionAvailable
                ? "Browser inspection unavailable on this page or shell"
                : "Inspect page capture, action evidence and failures"
          }
          disabled={!inspecting && !inspectionAvailable}
          onClick={() => setInspecting((open) => !open)}
        >
          <ScanSearch />
        </ToolButton>
        <DriverButton
          driver={current?.driver}
          onTakeOver={
            bridge?.takeOver === undefined ? undefined : () => bridge.takeOver?.(threadId)
          }
          onHandBack={
            bridge?.handBack === undefined ? undefined : () => bridge.handBack?.(threadId)
          }
        />
        {file !== undefined && (
          <ToolButton
            label="Pop out: read it in a window over the app"
            disabled={false}
            testId="preview-pop-out"
            onClick={() => setPoppedOut(true)}
          >
            <PictureInPicture2 />
          </ToolButton>
        )}
        {pinnable && (
          <ToolButton
            label="Pin to Pages: keep a copy of this page in Gram"
            disabled={pinning}
            onClick={() => void pin()}
          >
            <Pin />
          </ToolButton>
        )}
        <ToolButton
          label="Open in your browser"
          disabled={(current?.url ?? pageUrl ?? "") === ""}
          onClick={() => void openContentUrl(api, current?.url ?? pageUrl ?? "")}
        >
          <ExternalLink />
        </ToolButton>
      </div>
      <AgentActivity
        driver={current?.driver}
        action={current?.action}
        recording={current?.recording === true}
      />
      {picking && (
        <p
          role="status"
          data-testid="preview-picking"
          className="border-b border-border px-3 py-1.5 text-meta text-muted-foreground"
        >
          Click an element to add it to your message. Esc stops.
        </p>
      )}
      {refused && (
        <p role="alert" className="border-b border-border px-3 py-1.5 text-meta text-destructive">
          Only a web address opens here, such as localhost:3000 or example.com, or the full path of
          a Markdown or HTML file.
        </p>
      )}
      {pinError !== undefined && (
        <p
          role="alert"
          data-testid="preview-pin-error"
          className="border-b border-border px-3 py-1.5 text-meta text-destructive"
        >
          {pinError}
        </p>
      )}
      {inspecting && !inspectionAvailable && (
        <p
          role="status"
          className="border-b border-border px-3 py-1.5 text-meta text-muted-foreground"
        >
          Browser inspection became unavailable. The live Preview is restored when readable; close
          inspection above.
        </p>
      )}
      <div
        ref={placeholder}
        data-testid="preview-placeholder"
        data-showing={showing || undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        {inspectionVisible && current?.browserInspection !== undefined && bridge !== undefined ? (
          <BrowserInspectionPanel
            key={threadId}
            threadId={threadId}
            bridge={bridge}
            inspection={current.browserInspection}
            onClose={() => setInspecting(false)}
          />
        ) : fileFailed && written !== undefined ? (
          <div data-testid="preview-written" className="min-h-0 flex-1 overflow-auto">
            <p className="m-2 flex items-start gap-2 rounded-md border border-dashed border-edge px-3 py-2 text-meta text-muted-foreground">
              <History aria-hidden className="mt-0.5 size-icon-row shrink-0" />
              <span>
                {gone
                  ? "No longer in the thread's folder: it may have switched branch or removed the file since."
                  : `It can't be read now: ${errorMessage(filePreview.error)}.`}{" "}
                This is what it last wrote there, from the conversation.
              </span>
            </p>
            <MarkdownPreview
              key={`written:${file}`}
              threadId={threadId}
              root={markdownRoot(file, roots)}
              path={file}
              content={written}
              onOpen={(target) => showFileAt(threadId, roots, target)}
            />
          </div>
        ) : fileFailed ? (
          <div data-testid="preview-error" className="flex flex-col items-center gap-2">
            <PanelMessage>
              {gone
                ? `${file} is no longer in the thread's folder: it may have switched branch or removed the file since.`
                : `${file} can't be shown: ${errorMessage(filePreview.error)}`}
            </PanelMessage>
          </div>
        ) : markdown !== undefined ? (
          <div data-testid="preview-markdown" className="min-h-0 flex-1 overflow-auto">
            <MarkdownPreview
              key={markdown.path}
              threadId={threadId}
              root={markdownRoot(markdown.path, roots)}
              path={markdown.path}
              content={markdown.content}
              onOpen={(target) => {
                if (previewFileKind(target) !== undefined) {
                  previewFile(threadId, target, { previewPane: true });
                } else {
                  showFileAt(threadId, roots, target);
                }
              }}
            />
          </div>
        ) : page === undefined ? (
          <div data-testid="preview-empty" className="flex flex-col items-center gap-2">
            <PanelMessage icon={Globe}>
              Your app shows here: start its dev server, then pick its port, or type any address
              above. Markdown and HTML files the agent writes open here too. Sites you open here are
              yours alone: agents never read or drive them.
            </PanelMessage>
            <div className="flex flex-wrap justify-center gap-1">
              {(ports ?? []).map((port) => (
                <Button
                  key={port}
                  type="button"
                  size="xs"
                  variant="outline"
                  className="font-mono"
                  onClick={() => openPreview(threadId, localPortUrl(port))}
                >
                  :{port}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          failed && (
            <div data-testid="preview-error" className="flex flex-col items-center gap-2">
              <PanelMessage>
                {shownUrl} didn't load: {current.error}
              </PanelMessage>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => bridge?.reload(threadId)}
              >
                Retry
              </Button>
            </div>
          )
        )}
      </div>
      {poppedOut && file !== undefined && (
        <FileQuickLook threadId={threadId} path={file} onClose={() => setPoppedOut(false)} />
      )}
    </div>
  );
}
