import type { WhatsNewItem } from "../index";

export default {
  title: "A usage-limit hold ends when the limit no longer applies",
  body: "A thread held at a usage limit tries again by itself when its login changes, or when another thread on the same agent and login finishes a turn, and is held again only if the agent still refuses. The thread says why it is held and since when, and an orchestrator can resume its own held worker.",
} satisfies WhatsNewItem;
