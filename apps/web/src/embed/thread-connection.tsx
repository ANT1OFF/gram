import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { ApiProvider } from "@/api/context";
import { errorMessage } from "@/api/errors";
import { serverBaseOf, setServerBase, socketUrl } from "@/api/server-base";
import type { Api } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useBindingsStore } from "@/keyboard/bindings-store";
import { installKeyboard } from "@/keyboard/registry";
import { useSubscription } from "@/lib/effects";
import { Shimmer } from "@/motion";
import { PanelMessage } from "@/panels/panel-message";
import { useServerSettings } from "@/settings-sync/store";

import type { GramServer } from "./contract";
import { useEmbedShell } from "./store";

interface Connected {
  readonly api: Api;
  readonly queries: QueryClient;
}

export interface ThreadConnectionProps {
  readonly threadId: string;
  readonly server: GramServer | "mock";
  /** Said while it connects. */
  readonly opening: string;
  /** Shown under what it says until it is connected. */
  readonly meanwhile?: ReactNode;
  /** Told once connected on a page that hasn't mounted the app, before the children are drawn. */
  readonly onOpen?: (api: Api) => void;
  /** Told as it closes, before the connection does. */
  readonly onClose?: () => void;
  readonly children: ReactNode;
}

const readSettingsIntoTheStores = async (api: Api): Promise<void> => {
  const [settings, keys] = await Promise.all([api.getSettings(), api.getKeybindings()]);
  if (useServerSettings.getState().settings === undefined) useServerSettings.setState({ settings });
  useBindingsStore.getState().apply(keys);
};

let mockForThePage: Promise<Api> | undefined;

const mockServer = (): Promise<Api> =>
  (mockForThePage ??= import("@/api/mock").then(({ createMockApi }) =>
    createMockApi({ autoplay: false, standIns: true }),
  ));

const connect = async (server: GramServer | "mock"): Promise<Api> => {
  if (server === "mock") return mockServer();
  const { createRpcApi } = await import("@/api/rpc");
  return createRpcApi(socketUrl(location), server.session);
};

/**
 * One of the app's panels for a thread, on a page that hasn't mounted the app: a connection of its
 * own, which closes with it. The server decides what the person may do there, as for the app.
 */
export function ThreadConnection(props: ThreadConnectionProps) {
  const { server, threadId } = props;
  const [attempt, setAttempt] = useState(0);
  const at = server === "mock" ? server : serverBaseOf(server.base);
  return (
    <Connection
      {...props}
      key={`${at} ${threadId} ${attempt}`}
      onAgain={() => setAttempt((was) => was + 1)}
    />
  );
}

function Connection({
  server,
  opening,
  meanwhile,
  onOpen,
  onClose,
  onAgain,
  children,
}: ThreadConnectionProps & { onAgain: () => void }) {
  const [connected, setConnected] = useState<Connected>();
  const [problem, setProblem] = useState<string>();
  useSubscription(() => {
    let open = true;
    let api: Api | undefined;
    if (server !== "mock") setServerBase(server.base);
    void (async () => {
      try {
        const made = await connect(server);
        if (!open) return made.close?.();
        api = made;
        if (!useEmbedShell.getState().mounted) {
          onOpen?.(made);
          void readSettingsIntoTheStores(made).catch(() => undefined);
        }
        setConnected({ api: made, queries: new QueryClient() });
      } catch (error) {
        if (open) setProblem(errorMessage(error));
      }
    })();
    const keyboard = useEmbedShell.getState().mounted ? undefined : installKeyboard();
    return () => {
      open = false;
      keyboard?.();
      onClose?.();
      api?.close?.();
    };
    // oxlint-disable-next-line react/exhaustive-deps -- one connection for as long as it is shown
  }, []);
  if (problem !== undefined)
    return (
      <>
        <div className="flex flex-col items-center">
          <PanelMessage>{problem}</PanelMessage>
          <Button type="button" size="xs" variant="outline" onClick={onAgain}>
            Retry
          </Button>
        </div>
        {meanwhile}
      </>
    );
  if (connected === undefined)
    return (
      <>
        <PanelMessage>
          <Shimmer>{opening}</Shimmer>
        </PanelMessage>
        {meanwhile}
      </>
    );
  return (
    <ApiProvider api={connected.api}>
      <QueryClientProvider client={connected.queries}>
        <Reconnecting api={connected.api} />
        {children}
      </QueryClientProvider>
    </ApiProvider>
  );
}

function Reconnecting({ api }: { api: Api }) {
  const status = useSyncExternalStore(
    (told) => api.connection.subscribe(told),
    () => api.connection.get().status,
  );
  if (status !== "reconnecting") return null;
  return (
    <p role="status" className="border-b border-border px-2 py-1 text-meta text-muted-foreground">
      Reconnecting…
    </p>
  );
}
