export { AcpError, connectAcp, type AcpConnection } from "../acp/connection.ts";
export {
  ANTIGRAVITY_USAGE_MIN_VERSION,
  antigravitySubscriptionLimits,
  antigravityUsageEnv,
  isAntigravitySignedOut,
  isAntigravityUsageUnsupported,
  parseAntigravityUsageJson,
  parseAntigravityUsageJsonResult,
  parseAntigravityUsageOutput,
  parseAntigravityUsageText,
  parseAntigravityVersion,
  supportsAntigravityUsage,
  type AntigravityUsageParseResult,
} from "./limits.ts";
export {
  antigravityCurrentModel,
  antigravityMode,
  antigravityModels,
  antigravityToolName,
  autoAnswer,
  outputText,
  promptUsage,
  toolFor,
} from "./extensions.ts";
export {
  ANTIGRAVITY_AGENT_ARGS,
  ANTIGRAVITY_USAGE_ARGS,
  ANTIGRAVITY_VERSION_ARGS,
  API_KEY_NOTICE,
  ANTIGRAVITY_CAPABILITIES,
  makeAntigravityHost,
  SIGN_IN_MESSAGE,
  withHeadlessSignIn,
  type AntigravityUsageOutput,
  type RunAntigravityUsage,
} from "./session.ts";
export { AntigravityHost, AntigravityHostLive, type AntigravityHostLiveConfig } from "./live.ts";
export {
  CUSTOMIZATIONS_FOLDERS,
  CUSTOMIZATIONS_REFUSAL,
  refuseCustomizations,
  workspaceCustomizations,
} from "./workspace.ts";
export {
  OWNED_HOOKS_FILE,
  OWNED_SERVERS_FILE,
  ownedAntigravityHooks,
  ownedHooksText,
  ownedServersText,
} from "./own-config.ts";
export { antigravityMcpConfig, antigravityMcpConfigFile } from "./mcp-config.ts";
