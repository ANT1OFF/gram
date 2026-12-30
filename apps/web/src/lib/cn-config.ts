import type { ConfigExtension } from "cn/compiler";
import { TYPE_STEPS } from "@gram/themes";

/**
 * Gram's tokens (DESIGN.md → Tokens), as class merging has to know them. Without them, `text-meta`
 * reads as a text colour and `cn("text-meta", "text-muted-foreground")` drops the size; the
 * radius, shadow and spacing names would merge as unknown classes and never replace each other.
 */
export const cnConfig = {
  extend: {
    theme: {
      text: [...TYPE_STEPS, "code"],
      radius: ["2xs"],
      shadow: ["raised", "overlay", "composer"],
      spacing: [
        "tight",
        "inset",
        "list",
        "section",
        "icon-chip",
        "icon-row",
        "icon-bar",
        "icon-empty",
      ],
    },
  },
} satisfies ConfigExtension;
