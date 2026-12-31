import { effectiveCheckout, isLocalHost, type Thread } from "@gram/contracts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * What a thread on a machine is told of the link that opens a port of its work in a browser, with
 * the thread's own address in it (`ServerConfig.threadPortUrl`). Undefined where there is none: no
 * such address here, a thread on the server's own computer, or an id that isn't a UUID.
 */
export const portLinkNote = (
  template: string | undefined,
  thread: Pick<Thread, "id" | "checkout" | "currentCheckout">,
): string | undefined => {
  if (template === undefined || isLocalHost(effectiveCheckout(thread)) || !UUID.test(thread.id))
    return undefined;
  const address = template
    .replaceAll("$threadHex", thread.id.replaceAll("-", ""))
    .replaceAll("$port", "<port>");
  return `- To show a person a web server you run here, give them \`${address}\`, with its port (1024 or above) for \`<port>\`, never a localhost address. It opens in any browser for someone who is signed in and may open this thread and use its machine; nobody else. One link is one port: have the page's server proxy to any other port it calls. The server has to keep running after your turn, which a background task of your session may not: start it from this thread's folder in a session of its own (\`setsid nohup <command> >/tmp/server.log 2>&1 </dev/null &\`), and check that it answers before you give the link. It ends when this machine stops, as it does after a while without work, and has to be started again then: say so with the link.`;
};
