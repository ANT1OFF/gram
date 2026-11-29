import type { WhatsNewItem } from "../index";

export default {
  title: "The orchestrator is woken only for what it must act on",
  body: "A pull request opening, checks passing and progress from a worker still at work no longer wake the orchestrator on their own: they ride along with the next digest that matters, or come together after 20 quiet minutes. Questions, blocked or finished work, errors, merges and anything waiting on you still wake it at once, and digests carry only what changed, so it spends far fewer tokens. An orchestrator due to compact while idle now does so after a restart too.",
} satisfies WhatsNewItem;
