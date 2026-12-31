import { embeddingOn, ThreadId } from "@gram/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRoute,
  Link,
  RouterProvider,
  useNavigate,
  useParams,
  useRouterState,
  type AnyRoute,
} from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";

import { ApiProvider, createApi } from "@/api/context";
import { setPagePerson } from "@/api/page-person";
import { setServerBase } from "@/api/server-base";
import type { Api } from "@/api/types";
import { installKeyboard } from "@/keyboard/registry";
import { setAppBasePath, appBasePath } from "@/lib/app-path";
import { preloadPalette } from "@/palette/command-palette";
import { PanelMessage } from "@/panels/panel-message";
import { keepAppearanceOn } from "@/settings-sync";
import { createAppRouter } from "@/router";
import { TranscriptViewContext } from "@/thread/transcript-view";
import { routeTree } from "@/routeTree.gen";
import { whenIdleAfterPaint } from "@/shell/preload-after-paint";
import { useDraftStore } from "@/stores/drafts";

import type {
  GramHandle,
  MountGram,
  ShellContributions,
  ShellLinkComponent,
  ShellThreadComponent,
  ShellRoute,
  UseShellLocation,
} from "./contract";
import { carryMessages } from "./carried-messages";
import { forgetUnsent } from "./forget-unsent";
import { keepVoiceOnDevice } from "./device-voice";
import { ChatScreen, preloadChatScreen } from "./chat-screen";
import { hearOpenThread } from "./open-thread";
import { EMPTY_SHELL, routeProblem, shellFor, useEmbedShell } from "./store";
import { clearThreadNotice, clearThreadNotices, setThreadNotice } from "./thread-notice";
import { useNavigationStore } from "@/stores/navigation";
import { installHostTheme } from "@/theme/host-theme";
import { installLookDefaults } from "@/theme/look-defaults";
import { rereadTheme, themeStore } from "@/theme/store";
import { installHostedSkins } from "@/companion/skin-store";

import { personLook } from "./person-look";
import { applyGramTheme } from "./apply-theme";
import { bootTheme } from "./theme-boot";

const isThreadId = Schema.is(ThreadId);

function ShellPage({ route }: { route: ShellRoute }) {
  const params: Readonly<Record<string, string>> = useParams({ strict: false });
  const Page = route.component;
  return (
    <section
      data-testid="embed-page"
      data-path={route.path}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <Page params={params} />
    </section>
  );
}

const addedRoutes = (routes: readonly ShellRoute[]): AnyRoute[] => {
  const taken = new Set<string>();
  return routes.map((route) => {
    const problem = routeProblem(route.path, taken);
    if (problem !== undefined) throw new Error(`gram: ${problem}`);
    taken.add(route.path);
    return createRoute({
      getParentRoute: () => routeTree,
      path: route.path,
      component: () => <ShellPage route={route} />,
    });
  });
};

const withHostedMock = async (api: Api): Promise<void> => {
  await api.updateSettings({ hosting: { enabled: true } });
};

let mounted = false;
let pageServer: string | undefined;

/**
 * Mounts the whole app in `options.element`, against the server the options name. What `shell`
 * adds (pages, navigation groups, a switcher) is taken only from a server whose hosted features
 * are on: anywhere else the app is exactly as it is on its own.
 */
export const mountGram: MountGram = async (options) => {
  if (mounted) throw new Error("gram: the app is already mounted on this page");
  const mock = options.server === "mock";
  const server = mock ? "mock" : (options.server?.base ?? "");
  if (pageServer !== undefined && pageServer !== server) {
    throw new Error("gram: load the page again to show another server");
  }
  mounted = true;
  pageServer = server;
  let opened: Api | undefined;
  try {
    setServerBase(mock ? undefined : options.server?.base);
    setPagePerson(options.person);
    void useDraftStore.persist.rehydrate();
    setAppBasePath(options.basePath);
    installHostTheme(document, options.theme);
    installLookDefaults(options.defaults);
    rereadTheme();
    keepAppearanceOn(options.appearance ?? "server");
    bootTheme(
      document.documentElement,
      window.localStorage,
      undefined,
      options.theme,
      options.defaults,
    );
    applyGramTheme(options.theme, options.defaults);
    useNavigationStore.getState().setHost(options.defaults?.navigation);

    const gram = await createApi(
      mock ? "mock" : "rpc",
      typeof options.server === "object" ? options.server.session : undefined,
    );
    opened = gram;
    if (mock) {
      await withHostedMock(gram);
      for (const thread of options.mockThreads ?? []) await window.gramMock?.simulateThread(thread);
    }
    const settings = await gram.getSettings();
    const hosted = embeddingOn(settings);
    const shell: ShellContributions = shellFor(settings, options.shell);
    installHostedSkins(shell.companionSkins, options.defaults?.companion);
    const heard = options.voice === "device" ? keepVoiceOnDevice(gram) : gram;
    const api = shell.messages === undefined ? heard : carryMessages(heard, shell.messages);

    const queryClient = new QueryClient();
    const router = createAppRouter(queryClient, {
      basepath: appBasePath(),
      extra: addedRoutes(shell.routes ?? []),
    });
    useEmbedShell.setState({
      navigation: shell.navigation ?? [],
      workspaceSwitcher: shell.workspaceSwitcher,
      threads: shell.threads ?? "shown",
      panel: shell.panel ?? "shown",
      hosted,
      mounted: true,
      attention: shell.attention,
      threadsPage: shell.threadsPage ?? {},
      machines: shell.machines ?? {},
      signedInAs: shell.signedInAs,
      models: shell.models ?? {},
      palette: shell.palette ?? {},
      newEntry: shell.newEntry,
      toolCards: shell.toolCards ?? [],
      home: shell.home?.component,
      newForms: shell.newForms ?? {},
      sidebar: shell.sidebar ?? {},
      document: shell.document ?? {},
      repositories: shell.repositories,
      environments: shell.environments,
      settings: shell.settings ?? {},
      voice: shell.voice,
      approvals: shell.approvals,
      workspaceAction: shell.workspaceAction,
      chrome: options.chrome === "pane" ? "pane" : "window",
      frame: shell.frame,
      pageFrame: options.pageFrame,
      titles: Object.fromEntries([
        ...(shell.routes ?? []).flatMap((route) =>
          route.title === undefined ? [] : [[route.path, route.title] as const],
        ),
        ...(shell.home?.title === undefined ? [] : [["/", shell.home.title] as const]),
      ]),
    });
    const stopKeyboard = installKeyboard();
    const stopHearing = hearOpenThread(router, shell.onThread);

    const root = createRoot(options.element);
    root.render(
      <StrictMode>
        <ApiProvider api={api}>
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </ApiProvider>
      </StrictMode>,
    );

    const stopWarming = whenIdleAfterPaint(() => {
      preloadChatScreen();
      if (hosted) preloadPalette();
    });

    const handle: GramHandle = {
      shell: hosted ? "on" : "off",
      update: (next) => {
        if (!hosted) return;
        useEmbedShell.setState({
          ...("navigation" in next ? { navigation: next.navigation ?? [] } : {}),
          ...("workspaceSwitcher" in next ? { workspaceSwitcher: next.workspaceSwitcher } : {}),
          ...("threads" in next ? { threads: next.threads ?? "shown" } : {}),
          ...("panel" in next ? { panel: next.panel ?? "shown" } : {}),
          ...("attention" in next ? { attention: next.attention } : {}),
          ...("threadsPage" in next ? { threadsPage: next.threadsPage ?? {} } : {}),
          ...("newEntry" in next ? { newEntry: next.newEntry } : {}),
          ...("sidebar" in next ? { sidebar: next.sidebar ?? {} } : {}),
          ...("frame" in next ? { frame: next.frame } : {}),
          ...("document" in next ? { document: next.document ?? {} } : {}),
          ...("models" in next ? { models: next.models ?? {} } : {}),
          ...("palette" in next ? { palette: next.palette ?? {} } : {}),
        });
      },
      setThreadNotice: (threadId, notice) => {
        if (hosted) setThreadNotice(threadId, notice);
      },
      clearThreadNotice,
      forgetUnsent,
      look: personLook(themeStore),
      navigate: (to) => router.navigate({ to }),
      unmount: () => {
        stopWarming();
        stopKeyboard();
        stopHearing();
        root.unmount();
        router.history.destroy();
        useEmbedShell.setState(EMPTY_SHELL);
        clearThreadNotices();
        queryClient.clear();
        gram.close?.();
        mounted = false;
      },
    };
    return handle;
  } catch (error) {
    opened?.close?.();
    mounted = false;
    throw error;
  }
};

/** A link for the embedding app's pages and switcher: it moves the window, never reloads it. */
export const ShellLink: ShellLinkComponent = ({ to, className, children }) => (
  <Link to={to} {...(className === undefined ? {} : { className })}>
    {children}
  </Link>
);

/** A thread for the embedding app's pages: beside what the page shows, as a worker's is in a dock. */
export const ShellThread: ShellThreadComponent = ({
  threadId,
  placeholder,
  view,
  onShowDetails,
}) => {
  const shows = useMemo(() => ({ view, showDetails: onShowDetails }), [view, onShowDetails]);
  return (
    <TranscriptViewContext value={shows}>
      <div className="flex h-full min-h-0 flex-col" data-testid="shell-thread">
        {isThreadId(threadId) ? (
          <ChatScreen key={threadId} threadId={threadId} placeholder={placeholder} />
        ) : (
          <PanelMessage>This thread no longer exists.</PanelMessage>
        )}
      </div>
    </TranscriptViewContext>
  );
};

/** Where the window is under the app, and a way to move it, for the embedding app's components. */
export const useShellLocation: UseShellLocation = () => {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const search = useRouterState({ select: (state) => state.location.searchStr });
  const navigate = useNavigate();
  return {
    pathname,
    search,
    navigate: (to, options) =>
      navigate({
        to,
        ...(options?.replace === true ? { replace: true } : {}),
      }),
  };
};
