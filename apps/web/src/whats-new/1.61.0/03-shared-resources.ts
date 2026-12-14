import type { WhatsNewItem } from "../index";

export default {
  title: "Give workers turns with a shared resource",
  body: "Workers across machines in one workspace can reserve a resource for one job at a time or share a fixed number of slots. The Board shows who’s ahead in the queue, and Gram wakes the next worker when a slot opens.",
} satisfies WhatsNewItem;
