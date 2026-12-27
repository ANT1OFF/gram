import type { WhatsNewItem } from "../index";

export default {
  title: "A stopped orchestrator tries again by itself",
  body: "When an orchestrator can't start or its turns keep failing, Gram tries it again at growing waits, at most 8 hours apart. Write to it or change its model to try at once.",
} satisfies WhatsNewItem;
