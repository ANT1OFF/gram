import type { WhatsNewItem } from "../index";

export default {
  title: "The orchestrator follows up on stuck workers",
  body: "An orchestrator can rerun the failed CI jobs on its worker's pull request, once for each change pushed, and hears about a worker that has gone idle with work still open, so neither sits waiting.",
} satisfies WhatsNewItem;
