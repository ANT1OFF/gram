import {
  screenLabel,
  type ScreenContext,
  type ThreadSummary,
  type UserInput,
} from "@gram/contracts";
import { ArrowUp, Plus } from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";

import { useApi } from "@/api/context";
import { errorMessage, isKept } from "@/api/errors";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AttachmentChips } from "@/composer/attachment-chips";
import { useAttachments } from "@/composer/use-attachments";
import { DictationNotes, DictationStrip } from "@/dictation/composer-dictation";
import { formatKeys, isMac } from "@/keyboard/registry";
import { useLatest, useMountEffect, useSubscription } from "@/lib/effects";

import {
  asksToLook,
  attachCapture,
  canLook,
  canSee,
  captureFile,
  lookDecision,
  lookNow,
  notLookingWords,
  screenNow,
  useAwareness,
  useAwarenessSettings,
} from "./companion-awareness";
import { OwnAsk } from "./companion-asks";
import { handBack, useCompanionHost } from "./companion-host";
import { useCompanionSetupReady } from "./companion-setup-storage";
import { CompanionIcon } from "./companion-glyphs";
import { AllowedLine, CaptureChip, LookAsk, LookTool, SendsLine } from "./companion-look";
import {
  draftKey,
  failSend,
  noteKept,
  restoreFailed,
  stillThere,
  threadLife,
  useCompanionDrafts,
  useDraft,
} from "./companion-drafts";
import { useCompanion } from "./companion-store";
import { useTalk } from "./companion-talk";
import { commandEffect, requestTalk } from "./companion-voice";
import { desktopCompanion } from "./desktop-companion";

/** Sends and puts the companion away, giving the keyboard back to what the person was in. */
export const SEND_AND_RETURN = "mod+enter";

/**
 * Which send a key press in the box asks for: Enter sends and keeps the chat open for a follow-up,
 * Mod+Enter sends and puts the companion away, Shift+Enter is a new line. A held key repeating sends
 * nothing more, and neither does a key that is still composing text.
 */
export function sendKey(
  event: Pick<
    KeyboardEvent,
    "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing"
  >,
  mac: boolean,
): "send" | "sendAndReturn" | "repeat" | undefined {
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.isComposing)
    return undefined;
  if (event.repeat) return "repeat";
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (mod) return "sendAndReturn";
  return event.ctrlKey || event.metaKey ? undefined : "send";
}

export interface SayTo {
  readonly current: string;
  readonly choices: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The companion's composer: what the person types or dictates, files they attach, and "look at
 * this", sent to the thread (or steering it while a turn runs) with what they are in on their
 * screen when the settings allow it. Dictation runs from the window's hold key or a push-to-talk
 * key outside Gram, sending on release.
 */
export function Say({
  summary,
  to,
  label = "Message the orchestrator",
  tools,
}: {
  summary: ThreadSummary;
  to?: SayTo | undefined;
  /** The box's name for a screen reader; the visible prompt stays short. */
  label?: string | undefined;
  /** Buttons for the composer's row, kept behind its + with its own. */
  tools?: ReactNode;
}) {
  const api = useApi();
  const host = useCompanionHost();
  const setupIn = useCompanionSetupReady((s) => s.ready);
  const returnAfter = useRef(false);
  const setSendTo = useCompanion((s) => s.setSendTo);
  const threadId = summary.thread.id;
  const key = draftKey(threadId);
  const draft = useDraft(key);
  const text = draft.text;
  const put = useCompanionDrafts((s) => s.put);
  const setText = (value: string) => put(key, { text: value });
  const setListening = useCompanion((s) => s.setListening);
  const input = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const attachments = useAttachments({ threadId });
  const awareness = useAwarenessSettings();
  const allowedHere = useAwareness((s) => s.allowed.includes(threadId));
  const allow = useAwareness((s) => s.allow);
  const forget = useAwareness((s) => s.forget);
  const setSeen = useAwareness((s) => s.setSeen);
  const [capture, setCapture] = useState<{ file: File; url: string } | undefined>();
  const [asking, setAsking] = useState<
    { label: string | undefined; worded: string | undefined } | undefined
  >();
  const [lookNote, setLookNote] = useState<string | undefined>();
  const note = lookNote ?? draft.note;
  const setNote = (value: string | undefined) => put(key, { note: value });
  const [preview, setPreview] = useState<ScreenContext | undefined>();
  const [skipScreen, setSkipScreen] = useState(false);
  const [screenShown, setScreenShown] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const controls = useRef<HTMLDivElement>(null);
  useSubscription(() => {
    if (!toolsOpen) return undefined;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !controls.current?.contains(event.target))
        setToolsOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [toolsOpen]);
  const lookedFor = useRef<string | undefined>(undefined);
  const heldUrl = useRef<string | undefined>(undefined);
  const mounted = useRef(false);
  const sees = awareness.ambient && canSee();
  const allowedShown = allowedHere && awareness.look === "ask" && canLook();
  useMountEffect(() => {
    mounted.current = true;
    const field = input.current;
    const caret = useCompanionDrafts.getState().drafts[key]?.caret;
    if (field !== null && caret !== undefined) field.setSelectionRange(caret.start, caret.end);
    field?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
      if (heldUrl.current !== undefined) URL.revokeObjectURL(heldUrl.current);
      heldUrl.current = undefined;
    };
  });
  const dictation = useTalk({ input, form, text, setText, threadId });
  const ready = attachments.ready;
  const canSend =
    setupIn &&
    !attachments.uploading &&
    (text.trim() !== "" || ready.length > 0 || capture !== undefined);
  const holdCapture = (file: File | undefined) => {
    if (heldUrl.current !== undefined) URL.revokeObjectURL(heldUrl.current);
    const url = file === undefined ? undefined : URL.createObjectURL(file);
    heldUrl.current = url;
    setCapture(file === undefined || url === undefined ? undefined : { file, url });
  };
  const deliver = async (message: string, picture: File | undefined) => {
    const files = attachments.capture();
    const held = files.ready;
    const sentTo = key;
    const life = threadLife(threadId);
    const withScreen = sees && !skipScreen;
    attachments.clear();
    holdCapture(undefined);
    setSkipScreen(false);
    setScreenShown(false);
    lookedFor.current = undefined;
    if (to !== undefined) setSendTo(to.current);
    try {
      const [screen, captured] = await Promise.all([
        withScreen ? screenNow() : Promise.resolve(undefined),
        picture === undefined ? Promise.resolve(undefined) : attachCapture(api, threadId, picture),
      ]);
      const all = captured === undefined ? held : [...held, captured];
      const sent: UserInput = {
        text: message,
        ...(all.length > 0 ? { attachments: all } : {}),
        ...(screen === undefined ? {} : { screen }),
      };
      await (summary.status === "running" ? api.steer(threadId, sent) : api.send(threadId, sent));
    } catch (error) {
      if (isKept(error)) return noteKept(sentTo, errorMessage(error), life);
      console.error("companion: send", error);
      const here = stillThere(sentTo, life);
      if (here && held.length > 0) files.restore();
      const keep =
        picture !== undefined && here && mounted.current && heldUrl.current === undefined;
      if (keep) holdCapture(picture);
      const reason = error instanceof Error ? error.message : "the server refused it";
      failSend(
        sentTo,
        message,
        picture === undefined || keep
          ? reason
          : `${reason}. The screenshot wasn't kept: take it again if you need it`,
        life,
      );
    } finally {
      files.release();
    }
  };
  const take = async (
    trigger: "control" | "message",
    expect?: string,
    unasked = false,
  ): Promise<File | "ask" | undefined> => {
    const look = await lookNow(trigger, expect, unasked);
    if (!look.ok && look.reason === "ask") return "ask";
    if (!look.ok) {
      setLookNote(notLookingWords(look));
      return undefined;
    }
    setLookNote(undefined);
    return captureFile(look);
  };
  const hold = (picture: File | "ask" | undefined, worded: string | undefined) => {
    if (picture === undefined || picture === "ask" || !mounted.current) return;
    holdCapture(picture);
    if (worded !== undefined)
      setLookNote("Check the picture, then press Enter to send it with your message.");
  };
  const askFirst = async (worded: string | undefined) => {
    const screen = await screenNow(true);
    setAsking({ label: screen === undefined ? undefined : screenLabel(screen), worded });
  };
  const look = async (worded?: string) => {
    const decision = lookDecision(awareness.look, allowedHere);
    if (decision === "off") return;
    if (decision === "ask") return askFirst(worded);
    const picture = await take(
      worded === undefined ? "control" : "message",
      undefined,
      !allowedHere,
    );
    if (picture === "ask") return askFirst(worded);
    hold(picture, worded);
  };
  const answer = async (choice: "thread" | "once" | "no") => {
    const waiting = asking;
    setAsking(undefined);
    if (waiting === undefined) return;
    if (choice === "no") {
      if (waiting.worded !== undefined) {
        setText("");
        await deliver(waiting.worded, capture?.file);
      }
      return;
    }
    if (choice === "thread") allow(threadId);
    hold(await take("control", waiting.label), waiting.worded);
  };
  const lookLatest = useLatest(look);
  useSubscription(
    () =>
      useAwareness.subscribe((now, before) => {
        if (now.asked !== before.asked) void lookLatest.current();
      }),
    [lookLatest],
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const andReturn = returnAfter.current;
    returnAfter.current = false;
    if (!canSend || asking !== undefined) return;
    const message = text.trim();
    setLookNote(undefined);
    if (draft.failed === undefined) setNote(undefined);
    if (
      capture === undefined &&
      ready.length === 0 &&
      !attachments.uploading &&
      lookedFor.current !== message &&
      awareness.look !== "off" &&
      canLook() &&
      asksToLook(message)
    ) {
      lookedFor.current = message;
      void look(message);
      return;
    }
    put(key, { text: "", caret: undefined });
    setListening(false);
    void deliver(message, capture?.file);
    setToolsOpen(false);
    if (!andReturn) input.current?.focus({ preventScroll: true });
    if (!andReturn) return;
    useCompanion.getState().setOpen(false);
    handBack(host);
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    attachments.add(event.dataTransfer.files);
  };
  return (
    <form
      ref={form}
      onSubmit={submit}
      onKeyDownCapture={dictation.onKeyDownCapture}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
      className="companion-write flex shrink-0 flex-col gap-1"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !toolsOpen || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        setToolsOpen(false);
        input.current?.focus({ preventScroll: true });
      }}
    >
      {to !== undefined && (
        <label className="flex items-center gap-1.5 px-2 pt-1 text-meta text-muted-foreground">
          <span>To</span>
          <select
            data-testid="companion-send-to"
            value={to.current}
            onChange={(event) => setSendTo(event.target.value)}
            className="min-w-0 truncate rounded-xs bg-transparent font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {to.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {asking !== undefined && (
        <OwnAsk>
          <LookAsk
            label={asking.label}
            waiting={asking.worded !== undefined}
            keep={awareness.keep}
            onAnswer={(choice) => void answer(choice)}
          />
        </OwnAsk>
      )}
      {(note !== undefined || draft.failed !== undefined) && (
        <span
          role="status"
          data-testid="companion-say-note"
          className="flex items-center gap-2 px-2 pt-1 text-meta text-muted-foreground"
        >
          <span className="min-w-0 flex-1">{note ?? "Not sent yet."}</span>
          {draft.failed !== undefined && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              data-testid="companion-say-restore"
              onClick={() => restoreFailed(key)}
            >
              Put back
            </Button>
          )}
        </span>
      )}
      <AttachmentChips
        items={attachments.items}
        onRemove={attachments.remove}
        className="px-1 pt-1"
      />
      {capture !== undefined && (
        <CaptureChip
          name={capture.file.name}
          url={capture.url}
          onRemove={() => holdCapture(undefined)}
        />
      )}
      <div className="companion-write-row">
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          data-testid="companion-file-input"
          onChange={(event) => {
            if (event.target.files !== null) attachments.add(event.target.files);
            event.target.value = "";
          }}
        />

        <div ref={controls} className="companion-controls">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="companion-more rounded-full"
            aria-label={toolsOpen ? "Hide more" : "More"}
            aria-expanded={toolsOpen}
            aria-controls="companion-tools"
            data-testid="companion-more"
            onClick={() => setToolsOpen(!toolsOpen)}
          >
            <Plus />
          </Button>

          <span
            id="companion-tools"
            data-testid="companion-tools"
            data-open={toolsOpen || undefined}
            className="companion-tools"
            onClick={() => setToolsOpen(false)}
          >
            <CompanionIcon
              kind="attach"
              label="Attach files"
              testId="companion-attach"
              onClick={() => picker.current?.click()}
              className="companion-tool"
            />
            {tools}
            <LookTool />
            {(sees || allowedShown) && (
              <CompanionIcon
                kind="screen"
                label={
                  skipScreen
                    ? "Not sending what you're in this time"
                    : sees
                      ? "What your message carries of your screen"
                      : "Looks allowed in this thread"
                }
                testId="companion-screen"
                pressed={screenShown}
                onClick={() => setScreenShown(!screenShown)}
                className={cn("companion-tool", skipScreen && "companion-tool-on")}
              />
            )}
          </span>
        </div>
        <label className="companion-field">
          <textarea
            id="companion-input"
            ref={input}
            rows={1}
            autoComplete="off"
            aria-label={label}
            placeholder="Message"
            value={text}
            onChange={(event) => {
              dictation.typed();
              const field = event.target;
              put(key, {
                text: field.value,
                caret: { start: field.selectionStart, end: field.selectionEnd },
              });
              setListening(field.value.trim() !== "");
            }}
            onSelect={(event) => {
              const field = event.currentTarget;
              const now = useCompanionDrafts.getState().drafts[key]?.caret;
              if (now?.start === field.selectionStart && now.end === field.selectionEnd) return;
              if (field.value === "") return;
              put(key, { caret: { start: field.selectionStart, end: field.selectionEnd } });
            }}
            onFocus={() => {
              setListening(text.trim() !== "");
              if (sees)
                void screenNow().then((now) => {
                  setPreview(now);
                  setSeen(now);
                });
            }}
            onBlur={() => setListening(false)}
            aria-keyshortcuts={isMac() ? "Enter Meta+Enter" : "Enter Control+Enter"}
            onKeyDown={(event) => {
              const send = sendKey(event.nativeEvent, isMac());
              if (send === undefined) return;
              event.preventDefault();
              if (send === "repeat") return;
              returnAfter.current = send === "sendAndReturn";
              event.currentTarget.form?.requestSubmit();
            }}
            onPaste={(event) => {
              if (attachments.add(event.clipboardData.files)) event.preventDefault();
            }}
            className="companion-input min-w-0 resize-none bg-transparent outline-none [field-sizing:content]"
          />
        </label>
        <Button
          type="submit"
          size="icon-sm"
          variant="ghost"
          className="companion-send rounded-full"
          aria-label="Send"
          onMouseDown={(event) => event.preventDefault()}
          title={`Send · ${formatKeys(SEND_AND_RETURN)} sends and puts the companion away`}
          disabled={!canSend || asking !== undefined}
        >
          <ArrowUp />
        </Button>
      </div>
      {dictation.partial !== "" && <DictationStrip partial={dictation.partial} />}
      <DictationNotes dictation={dictation} />
      {screenShown && sees && (
        <SendsLine
          preview={preview}
          skipped={skipScreen}
          onSkip={() => setSkipScreen((now) => !now)}
        />
      )}
      {screenShown && allowedShown && <AllowedLine onStop={() => forget(threadId)} />}
    </form>
  );
}

/**
 * In the companion window: a summon or push-to-talk key pressed outside Gram opens the chat with
 * its input focused, or puts it back, and the talk keys listen and send.
 */
export function useCompanionCommands(windowed: boolean) {
  useSubscription(() => {
    const bridge = windowed ? desktopCompanion() : undefined;
    return bridge?.onCommand?.((command) => {
      const companion = useCompanion.getState();
      const effect = commandEffect(command, companion.open && document.hasFocus());
      if (!effect.open) {
        companion.setOpen(false);
        bridge.dismiss?.();
        return;
      }
      if (!companion.open) companion.setOpen(true);
      else document.getElementById("companion-input")?.focus({ preventScroll: true });
      if (effect.talk !== undefined) requestTalk(effect.talk);
    });
  }, [windowed]);
}
