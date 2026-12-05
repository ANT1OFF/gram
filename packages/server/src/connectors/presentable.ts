import { MASKED_VALUE, presentableUrl, type ConfiguredServer } from "@gram/contracts";

import { redactText } from "../logging/redact.ts";

const SECRET_FLAG =
  /^--?[\w-]*(?:token|secret|password|passphrase|api[-_]?key|credential|header|auth)[\w-]*$/i;

const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;

const USERINFO = /(\/\/)\S*@/g;

/**
 * A server's address as the UI may see it. The readers already dropped header and env values; what
 * is left can still carry a credential in the URL or in a command's arguments, so those are masked
 * here, before the RPC boundary. Anything masked counts as a value the server carries: a copy made
 * from what the UI holds would be missing it.
 */
export const presentable = (server: ConfiguredServer): ConfiguredServer => {
  const url = server.url === undefined ? undefined : presentableUrl(server.url);
  const command = server.command === undefined ? undefined : redactText(server.command);
  const args = server.args?.map((arg, i, all) => {
    if (i > 0 && SECRET_FLAG.test(all[i - 1]!) && !arg.startsWith("-")) return MASKED_VALUE;
    const inline = arg.indexOf("=");
    if (inline > 0 && SECRET_FLAG.test(arg.slice(0, inline))) {
      return `${arg.slice(0, inline)}=${MASKED_VALUE}`;
    }
    return redactText(
      arg.replace(USERINFO, "$1").replace(URL_IN_TEXT, (found) => presentableUrl(found)),
    );
  });
  const masked =
    url !== server.url ||
    command !== server.command ||
    (args ?? []).some((arg, i) => arg !== server.args![i]);
  return {
    ...server,
    ...(url === undefined ? {} : { url }),
    ...(command === undefined ? {} : { command }),
    ...(args === undefined ? {} : { args }),
    carriesValues: server.carriesValues || masked,
  };
};
