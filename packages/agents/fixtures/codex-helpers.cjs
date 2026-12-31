// Invented stdio app-server whose one turn starts a helper, and that helper one of its own. Each
// asks an approval on its own thread, as Codex's helpers do. What the client answers is logged.
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.180.0");
  process.exit(0);
}
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const note = (method, params) => send({ method, params });
const log = (msg) => fs.appendFileSync(process.env.GRAM_HELPER_LOG, JSON.stringify(msg) + "\n");
const LEAD = "lead";
const turn = (id, status) => ({ id, status, items: [], itemsView: "full", error: null });
const item = (method, threadId, turnId, it) =>
  note(method, { threadId, turnId, startedAtMs: 1, completedAtMs: 2, item: it });
const started = (from, turnId, id, path) => {
  const it = {
    type: "subAgentActivity",
    id: `spawn-${id}`,
    kind: "started",
    agentThreadId: id,
    agentPath: path,
    model: null,
    reasoningEffort: null,
  };
  item("item/started", from, turnId, it);
  item("item/completed", from, turnId, it);
  note("turn/started", { threadId: id, turn: turn(`turn-${id}`, "inProgress") });
};
const ask = (method, id, threadId, params) =>
  send({
    method,
    id,
    params: { threadId, turnId: `turn-${threadId}`, itemId: `item-${id}`, startedAtMs: 1, ...params },
  });
const end = (threadId) =>
  note("turn/completed", { threadId, turn: turn(`turn-${threadId}`, "completed") });
const askedOn = { 101: "kid", 102: "grandkid", 103: "stranger" };

require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.method === undefined) {
      log({ answered: msg.id, result: msg.result });
      note("serverRequest/resolved", { threadId: askedOn[msg.id], requestId: msg.id });
      if (msg.id === 101) end("kid");
      if (msg.id === 102) end("grandkid");
      return;
    }
    if (msg.id === undefined) return;
    const respond = (result) => send({ id: msg.id, result });
    switch (msg.method) {
      case "config/read":
        return respond({ config: {}, origins: {} });
      case "mcpServerStatus/list":
        return respond({ data: [], nextCursor: null });
      case "skills/list":
        return respond({ data: [] });
      case "thread/start":
        return respond({ thread: { id: LEAD, cwd: msg.params.cwd, turns: [] }, model: "invented" });
      case "turn/interrupt":
        log({ interrupted: msg.params });
        return respond({});
      case "turn/start": {
        respond({ turn: turn("turn-lead", "inProgress") });
        note("turn/started", { threadId: LEAD, turn: turn("turn-lead", "inProgress") });
        started(LEAD, "turn-lead", "kid", "/root/tests");
        started("kid", "turn-kid", "grandkid", "/root/tests/deeper");
        const text = { type: "agentMessage", id: "kid-text", text: "KID-TEXT", phase: null };
        item("item/started", "kid", "turn-kid", text);
        item("item/completed", "kid", "turn-kid", text);
        item("item/started", "kid", "turn-kid", {
          type: "fileChange",
          id: "item-101",
          status: "inProgress",
          changes: [{ path: "/repo/kid.txt", kind: { type: "add" }, diff: "x" }],
        });
        ask("item/fileChange/requestApproval", 101, "kid", {});
        ask("item/commandExecution/requestApproval", 102, "grandkid", {
          kind: "command",
          environmentId: "local",
          command: "git push",
          cwd: "/repo",
          commandActions: [{ type: "unknown", command: "git push" }],
          availableDecisions: ["accept", "cancel"],
        });
        ask("item/fileChange/requestApproval", 103, "stranger", {});
        return end(LEAD);
      }
      default:
        return respond({});
    }
  });
