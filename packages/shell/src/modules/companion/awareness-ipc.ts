import type { CompanionAwareness, CompanionLook } from "@gram/contracts/desktop-bridge";
import { dirname, join } from "node:path";

import { dialog, type BrowserWindow, type WebContents } from "electron";

import { Channels } from "../../channels.ts";
import type { ShellIpc } from "../ipc.ts";
import { hyprlandAwareness, readAwareness, readLookRequest } from "./awareness.ts";
import { macAwareness } from "./awareness-mac.ts";
import {
  loosening,
  readHeldAwareness,
  strictest,
  writeHeldAwareness,
} from "./awareness-settings.ts";
import { gestureGate } from "./gesture.ts";
import { waylandHyprland } from "./hyprland.ts";

type Awareness = Pick<ReturnType<typeof hyprlandAwareness>, "focused" | "look">;

const awarenessFor = (title: string): Awareness | undefined => {
  if (process.platform === "darwin") return macAwareness();
  const socket = waylandHyprland();
  return socket === undefined
    ? undefined
    : hyprlandAwareness({
        socket,
        isCompanion: (each) => each.pid === process.pid && each.title === title,
      });
};

interface AwarenessDeps {
  readonly own: (sender: WebContents) => boolean;
  readonly window: () => BrowserWindow | undefined;
  readonly title: string;
  readonly storePath: string;
  readonly log: (message: string, error?: unknown) => void;
}

/**
 * What the companion may see of the screen: the person's awareness settings, held by the shell and
 * loosened only after its own dialog, the focused window when they send, and one picture when
 * their latest press asked for it. Returns the gesture gate the window's input feeds.
 */
export function installAwareness(ipc: ShellIpc, deps: AwarenessDeps) {
  const gesture = gestureGate();
  const heldPath = join(dirname(deps.storePath), "companion-awareness.json");
  let settings: CompanionAwareness = readHeldAwareness(heldPath);
  let asking: CompanionAwareness | undefined;
  const awareness = awarenessFor(deps.title);
  const hold = (next: CompanionAwareness) => {
    settings = next;
    writeHeldAwareness(heldPath, next);
  };
  const confirmLoosening = async (question: string) => {
    const options = {
      type: "question" as const,
      buttons: ["Change", "Keep as it was"],
      defaultId: 1,
      cancelId: 1,
      title: "Companion awareness",
      message: "Let the companion see more of your screen?",
      detail: question,
    };
    const shown = deps.window();
    const answer = await (shown === undefined
      ? dialog.showMessageBox(options)
      : dialog.showMessageBox(shown, options));
    return answer.response === 0;
  };
  ipc.on(Channels.companionAwareness, (event, input) => {
    const next = readAwareness(input);
    if (next === undefined || !deps.own(event.sender)) return;
    if (asking !== undefined) {
      asking = next;
      return;
    }
    const question = loosening(settings, next);
    if (question === undefined) return hold(next);
    const before = settings;
    hold(strictest(before, next));
    asking = next;
    void confirmLoosening(question)
      .catch(() => false)
      .then((yes) => {
        const latest = asking ?? next;
        asking = undefined;
        const asked = yes && loosening(next, latest) === undefined;
        hold(asked || loosening(before, latest) === undefined ? latest : strictest(before, latest));
      });
  });
  ipc.handle(Channels.companionFocused, async (input, event) => {
    const forLook =
      typeof input === "object" && input !== null && "forLook" in input && input.forLook === true;
    const allowed = settings.ambient || (forLook && settings.look !== "off");
    if (!deps.own(event.sender) || awareness === undefined || !allowed) return undefined;
    return awareness.focused(settings.hidden).catch(() => {
      deps.log("companion: couldn't read the focused window");
      return undefined;
    });
  });
  let looking = false;
  ipc.handle(Channels.companionLook, async (input, event): Promise<CompanionLook> => {
    const request = readLookRequest(input);
    if (request === undefined || !deps.own(event.sender)) return { ok: false, reason: "failed" };
    if (settings.look === "off") return { ok: false, reason: "off" };
    if (request.unasked && settings.look !== "allow") return { ok: false, reason: "ask" };
    if (awareness === undefined) return { ok: false, reason: "unsupported" };
    if (!gesture.take(request.trigger)) return { ok: false, reason: "unasked" };
    if (looking) return { ok: false, reason: "failed" };
    looking = true;
    try {
      return await awareness.look(settings.hidden, request.expect);
    } catch {
      deps.log("companion: couldn't take a picture");
      return { ok: false, reason: "failed" };
    } finally {
      looking = false;
    }
  });
  return gesture;
}
