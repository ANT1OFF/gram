import type { OperatorSignIn } from "@gram/agents/claude";

/** Names the command a provisioned machine's Claude Code runs for its key, for its memory updates. */
export const HOST_KEY_HELPER_ENV = "GRAM_HOST_CLAUDE_KEY_HELPER";

/**
 * The sign-in whoever provisioned this machine started its host with: the key helper named for it,
 * and the host's own `ANTHROPIC_BASE_URL`. Nothing else of the environment is taken.
 */
export const operatorSignInFrom = (
  env: Readonly<Record<string, string | undefined>>,
): { readonly operatorSignIn?: OperatorSignIn } => {
  const apiKeyHelper = env[HOST_KEY_HELPER_ENV];
  if (apiKeyHelper === undefined || apiKeyHelper.trim() === "") return {};
  const baseUrl = env["ANTHROPIC_BASE_URL"];
  return {
    operatorSignIn: {
      apiKeyHelper,
      ...(baseUrl === undefined || baseUrl === "" ? {} : { baseUrl }),
    },
  };
};
