import type { WhatsNewItem } from "../index";

export default {
  title: "A new install asks whether agents keep running after you quit",
  body: "On macOS and Linux, the first-run welcome asks once, under When you quit Gram: Stop them, or Keep them running, which installs a service of yours that runs agents after you quit, using your subscription. Settings → General still changes it.",
} satisfies WhatsNewItem;
