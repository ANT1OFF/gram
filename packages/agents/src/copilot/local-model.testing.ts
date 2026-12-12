import { CopilotClient, type CopilotSession } from "@microsoft/copilot-sdk";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

type Json = Record<string, unknown>;

const chunk = (choice: Json) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, ...choice }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`;

/**
 * A local OpenAI-style model for the pinned runtime: it runs `command` through the agent's `bash`
 * tool until the conversation holds the tool's result, then says "done". It answers from what it is
 * sent, not from how many requests came before, so a request the runtime retries or adds gets the
 * same answer. `answers` collects what the tool told the model.
 * Every session the runtime opens while it runs is signed in as Gram's (`getAuthStatus`) and talks to
 * it; `opened` holds those sessions. No network, no sign-in. Close `server` when done.
 */
export const localModel = async (command: string) => {
  const answers: Array<string> = [];
  const server: Server = createServer((req, res) => {
    let text = "";
    req.on("data", (part: Buffer) => (text += part.toString("utf8")));
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.end(JSON.stringify({ data: [{ id: "m", object: "model" }] }));
        return;
      }
      const messages =
        (JSON.parse(text || "{}") as { messages?: ReadonlyArray<Json> }).messages ?? [];
      const results = messages.filter((message) => message["role"] === "tool");
      for (const message of results) answers.push(JSON.stringify(message["content"]));
      const call = results.length === 0;
      const delta = call
        ? {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: {
                  name: "bash",
                  arguments: JSON.stringify({ command, description: "probe", mode: "sync" }),
                },
              },
            ],
          }
        : { role: "assistant", content: "done" };
      res.setHeader("content-type", "text/event-stream");
      res.end(
        chunk({ delta, finish_reason: null }) +
          chunk({ delta: {}, finish_reason: call ? "tool_calls" : "stop" }) +
          "data: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const port = (server.address() as AddressInfo).port;
  vi.spyOn(CopilotClient.prototype, "getAuthStatus").mockResolvedValue({
    isAuthenticated: true,
    authType: "user",
  });
  const opened: Array<CopilotSession> = [];
  const create = CopilotClient.prototype.createSession;
  vi.spyOn(CopilotClient.prototype, "createSession").mockImplementation(async function (
    this: CopilotClient,
    config,
  ) {
    const session = await create.call(this, {
      ...config,
      model: "fake/m",
      inference: {
        providers: [{ name: "fake", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "x" }],
        models: [{ id: "m", provider: "fake" }],
      },
    });
    opened.push(session);
    return session;
  });
  return { server, answers, opened };
};
