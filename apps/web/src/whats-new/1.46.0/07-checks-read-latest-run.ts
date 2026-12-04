import type { WhatsNewItem } from "../index";

export default {
  title: "A pull request's checks follow its latest run",
  body: "A run replaced by a newer run of the same workflow no longer counts, so a cancelled run's failures don't mark a pull request failing or hold its merge, and the checks count leaves them out. When a check fails while the rest of its run is still going, the agent watching it is woken again once the run finishes and the failed jobs can be rerun.",
} satisfies WhatsNewItem;
