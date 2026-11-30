import type { WhatsNewItem } from "../index";

export default {
  title: "Idle worker machines pause",
  body: "A dedicated hosted worker machine whose worker is only waiting on CI, a review or a scheduled wake pauses after ten quiet minutes, once its work is saved, and shows paused while idle. It starts again when its worker is needed, where the machine's provider supports pausing.",
} satisfies WhatsNewItem;
