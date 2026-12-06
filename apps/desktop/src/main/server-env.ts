import { APP_EXECUTABLE_ENV } from "@gram/server/host/launch-args";

const FAKE_AGENT_KEYS = ["GRAM_FAKE_AGENT", "GRAM_FAKE_AGENT_REPLY"] as const;

const CONTAINER_KEYS = ["GRAM_CONTAINER", "GRAM_LISTEN_HOST"] as const;

/**
 * The shell's environment as the server inherits it. The desktop's server always listens on
 * loopback, so the container's listen variables are dropped. In a packaged build a variable must
 * not be able to replace the user's agents, so the fake's are dropped too. A `--smoke` run keeps
 * them: the release's packaged check boots on the fake, takes no turn and exits on its own. A
 * `--journey` run (the packaged hosted journey check) keeps them too, as the same `smoke` here.
 * It also names the app's own `executable` (`APP_EXECUTABLE_ENV`), over any the shell set: the
 * server runs as a helper that starts nothing, so what it starts from the app's files runs on it.
 */
export function inheritedServerEnv(
  env: NodeJS.ProcessEnv,
  { packaged, smoke }: { readonly packaged: boolean; readonly smoke: boolean },
  executable: string = process.execPath,
): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = { ...env, [APP_EXECUTABLE_ENV]: executable };
  for (const key of CONTAINER_KEYS) delete inherited[key];
  if (!packaged || smoke) return inherited;
  for (const key of FAKE_AGENT_KEYS) delete inherited[key];
  return inherited;
}
