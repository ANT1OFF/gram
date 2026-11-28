import type { WhatsNewItem } from "../index";

export default {
  title: "The helper no longer suggests tasks or keeps plans",
  body: "The helper model no longer adds suggested items to Waiting on you, and it no longer writes a thread's plan, so the plan strip loses Refresh and Rebuild and Settings → Agents & models → AI helpers loses its Thread plans switch. Plans from your agents, your orchestrator and you work as before, and the helper still marks a waiting item done when you say you've handled it.",
} satisfies WhatsNewItem;
