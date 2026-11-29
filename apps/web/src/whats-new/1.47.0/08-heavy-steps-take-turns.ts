import type { WhatsNewItem } from "../index";

export default {
  title: "Heavy steps take turns on a shared machine",
  body: "On a shared hosted machine, heavy steps such as a full check, a build or a run of the tests go one at a time, or two at a time on a 16 GB machine, so one worker's build no longer takes its neighbours' down. Pick Grow under Heavy steps in the workspace's settings to have the machine grow for them instead, which costs more.",
} satisfies WhatsNewItem;
