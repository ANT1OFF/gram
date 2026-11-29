import type { WhatsNewItem } from "../index";

export default {
  title: "Heavy steps take turns on a shared machine",
  body: "On a shared hosted machine, one full check, build or test run goes at a time (two at 16 GB), so one worker's build no longer takes its neighbours' down. Pick Grow under Heavy steps in the workspace's settings to have the machine grow for them instead, which costs more.",
} satisfies WhatsNewItem;
