import { appendFileSync } from "node:fs";

/**
 * A stand-in for the Copilot runtime, for tests: it speaks the SDK's JSON-RPC over stdio
 * (`Content-Length` frames, protocol 4), answers the calls a started runtime is asked, and exits
 * once its input closes, as the real one does. It records its start (pid, arguments, the names in
 * its environment) and every request to the file `FAKE_COPILOT_RECORD` names. No network, no
 * sign-in, no real runtime. `FAKE_COPILOT_VERSION` sets the version it reports.
 */
export const runFakeRuntime = (): void => {
  type Json = Record<string, unknown>;
  const recordFile = process.env["FAKE_COPILOT_RECORD"];
  const note = (entry: Json) => {
    if (recordFile !== undefined) appendFileSync(recordFile, `${JSON.stringify(entry)}\n`);
  };
  note({
    kind: "start",
    pid: process.pid,
    args: process.argv.slice(2),
    env: Object.keys(process.env).toSorted(),
    copilotHome: process.env["COPILOT_HOME"],
    ghConfigDir: process.env["GH_CONFIG_DIR"],
    keytarOff: process.env["COPILOT_DISABLE_KEYTAR"],
  });

  const write = (message: Json) => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };

  const handle = (method: string): unknown => {
    switch (method) {
      case "connect":
        return { protocolVersion: 4 };
      case "ping":
        return { message: "pong", timestamp: new Date().toISOString(), protocolVersion: 4 };
      case "status.get":
        return { version: process.env["FAKE_COPILOT_VERSION"] ?? "1.0.123", protocolVersion: 4 };
      case "auth.getStatus":
        return { isAuthenticated: false };
      default:
        return {};
    }
  };

  let buffer = Buffer.alloc(0);
  process.stdin.on("data", (data: Buffer) => {
    buffer = Buffer.concat([buffer, data]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(
        /Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1],
      );
      if (buffer.length < headerEnd + 4 + length) return;
      const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
      buffer = buffer.subarray(headerEnd + 4 + length);
      const message = JSON.parse(body) as Json;
      const method = message["method"];
      if (typeof method !== "string") continue;
      note({ kind: "request", method });
      const result = handle(method);
      if (message["id"] !== undefined) write({ id: message["id"], result });
    }
  });
  process.stdin.on("end", () => process.exit(0));
};
