import type { WhatsNewItem } from "../index";

export default {
  title: "Antigravity and Grok Build start again",
  body: "Antigravity and Grok Build sessions start again in the desktop app, and an orchestrator can start workers again while an Antigravity model is on its worker list. If the clean start can't be prepared for one agent, only that agent is refused. An orchestrator can also move a worker to another machine again, and a move that can't happen no longer starts machines it doesn't use.",
} satisfies WhatsNewItem;
