import { MockAgentRuntime, MockCliUpdates, mockAgentRuntimes } from "../mock-agent-runtime";
import { MockCopilotAccount } from "../mock-copilot-account";
import type { MockWorld } from "../mock-world";
import type { AgentRuntimeApi } from "./types";

/**
 * `AgentRuntimeApi` over `MockAgentRuntime`, `MockCliUpdates` and `MockCopilotAccount`, which
 * specs drive through `agentRuntime`, `cliUpdates` and `copilot`.
 */
export function createAgentRuntimeMock(world: MockWorld) {
  const agentRuntime = new MockAgentRuntime();
  const cliUpdates = new MockCliUpdates(() => world.threads());
  const copilot = new MockCopilotAccount();
  const listing = () => cliUpdates.applyTo(agentRuntime.applyTo(mockAgentRuntimes()));
  return {
    agentRuntime,
    cliUpdates,
    agentRuntimes: async () => listing(),
    runtimeInstallState: (agent) => agentRuntime.state(agent),
    watchRuntimeInstall: (agent, signal) => agentRuntime.watch(agent, signal),
    installRuntime: (agent, version) => agentRuntime.install(agent, version),
    cancelRuntimeInstall: (agent) => agentRuntime.cancel(agent),
    rollbackRuntime: (agent) => agentRuntime.rollback(agent),
    setRuntimeSource: async (agent, source) => {
      await agentRuntime.useSource(agent, source);
      await world.setCodexRuntime(source);
    },
    updateCli: (agent, command) => cliUpdates.start(agent, command, listing()),
    watchCliUpdate: (agent, signal) => cliUpdates.watch(agent, signal),
    cancelCliUpdate: (agent) => cliUpdates.cancel(agent),
    copilot,
    copilotAccount: () => copilot.get(),
    watchCopilotAccount: (signal) => copilot.watch(signal),
    copilotSignIn: (download) => copilot.signIn(download),
    copilotConsent: (allow) => copilot.consent(allow),
    copilotCancelSignIn: () => copilot.cancel(),
    copilotSignOut: () => copilot.signOut(),
  } satisfies AgentRuntimeApi & {
    agentRuntime: MockAgentRuntime;
    cliUpdates: MockCliUpdates;
    copilot: MockCopilotAccount;
  };
}
