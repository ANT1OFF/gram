import { SteerUnconfirmed } from "@gram/agents";
import type { AgentCapabilities, AgentModel } from "@gram/contracts";

export const FAKE_CAPABILITIES: AgentCapabilities = {
  fork: true,
  rewind: "history",
  steer: true,
  steerInterrupt: true,
  planMode: true,
  approvalScopes: ["once", "session", "always"],
  userQuestions: true,
  costReporting: true,
  perTurnModel: true,
  reasoningEffort: false,
  listSessions: false,
  subagentStreams: false,
  stopTasks: true,
};

export const FAKE_MODELS: ReadonlyArray<AgentModel> = [
  { id: "fake-opus", displayName: "Fake Opus (echo)", supportsEffort: false, isDefault: true },
  { id: "fake-haiku", displayName: "Fake Haiku (echo)", supportsEffort: false },
];

/** What a fake session's `steer` dies with when set to fail: a refusal, or `SteerUnconfirmed`. */
export const rejectedSteer = (fails: true | "unconfirmed") =>
  fails === "unconfirmed"
    ? new SteerUnconfirmed({ message: "The agent may or may not have taken it." })
    : new Error("the agent rejected the steer");
