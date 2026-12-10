import { run, untilGone, iterate, type RpcContext } from "../rpc-client";
import type { AgentRuntimeApi } from "./types";
import { tagOf } from "../errors";

/** `AgentRuntimeApi` over the RPC client. */
export const agentRuntimeRpc = ({ client, connection }: RpcContext): AgentRuntimeApi => ({
  agentRuntimes: (refresh) =>
    run(client["agentRuntime.list"](refresh === undefined ? {} : { refresh })),
  runtimeInstallState: (agent) => run(client["agentRuntime.installState"]({ agent })),
  watchRuntimeInstall: (agent, signal) =>
    untilGone(
      (s) => iterate(client["agentRuntime.watchInstall"]({ agent }), s),
      connection,
      signal,
      (error) => tagOf(error) === "RuntimeInstallRefused",
    ),
  installRuntime: (agent, version) => run(client["agentRuntime.install"]({ agent, version })),
  cancelRuntimeInstall: (agent) => run(client["agentRuntime.cancel"]({ agent })),
  rollbackRuntime: (agent) => run(client["agentRuntime.rollback"]({ agent })),
  setRuntimeSource: (agent, source) => run(client["agentRuntime.useSource"]({ agent, source })),
  updateCli: (agent, command) => run(client["agentRuntime.update"]({ agent, command })),
  watchCliUpdate: (agent, signal) =>
    untilGone((s) => iterate(client["agentRuntime.watchUpdate"]({ agent }), s), connection, signal),
  cancelCliUpdate: (agent) => run(client["agentRuntime.cancelUpdate"]({ agent })),
  copilotAccount: () => run(client["agentRuntime.copilotAccount"]({})),
  watchCopilotAccount: (signal) =>
    untilGone(
      (s) => iterate(client["agentRuntime.watchCopilotAccount"]({}), s),
      connection,
      signal,
    ),
  copilotSignIn: (download) => run(client["agentRuntime.copilotSignIn"]({ download })),
  copilotConsent: (allowPlaintext) =>
    run(client["agentRuntime.copilotConsent"]({ allowPlaintext })),
  copilotCancelSignIn: () => run(client["agentRuntime.copilotCancelSignIn"]({})),
  copilotSignOut: () => run(client["agentRuntime.copilotSignOut"]({})),
});
