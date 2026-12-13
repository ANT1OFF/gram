import type { WhatsNewItem } from "../index";

export default {
  title: "Keep several pull requests moving",
  body: "A worker can now queue several pull requests from one thread to merge as each becomes ready. If a pull request sits ready for 15 minutes with no merge planned and no hold, Gram alerts the orchestrator.",
} satisfies WhatsNewItem;
