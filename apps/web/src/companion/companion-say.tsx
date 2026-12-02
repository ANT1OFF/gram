import {
  screenLabel,
  type ScreenContext,
  type ThreadSummary,
  type UserInput,
} from "@gram/contracts";
import { ArrowUp, Plus } from "lucide-react";
import { useRef, useState, type DragEvent, type FormEvent } from "react";

import { useApi } from "@/api/context";
import { Button } from "@/components/ui/button";
import { AttachmentChips } from "@/composer/attachment-chips";
import { useAttachments } from "@/composer/use-attachments";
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
import { AllowedLine, CaptureChip, LookAsk, SendsLine } from "./companion-look";
import { useCompanion } from "./companion-store";

export interface SayTo {
  readonly current: string;
  readonly choices: readonly { readonly id: string; readonly name: string }[];
}

/**
 * The companion's composer: what the person types, files they attach, and "look at this", sent to
 * the thread with what they are in on their screen when the settings allow it.
 */
export function Say({
  summary,
  to,
  placeholder = "Message the orchestrator…",
}: {
  summary: ThreadSummary;
  to?: SayTo | undefined;
  placeholder?: string | undefined;
}) {
  const api = useApi();
  const setSendTo = useCompanion((s) => s.setSendTo);
  const [text, setText] = useState("");
  const setListening = useCompanion((s) => s.setListening);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const threadId = summary.thread.id;
  const attachments = useAttachments({ threadId });
  const awareness = useAwarenessSettings();
  const allowedHere = useAwareness((s) => s.allowed.includes(threadId));
  const allow = useAwareness((s) => s.allow);
  const forget = useAwareness((s) => s.forget);
  const [capture, setCapture] = useState<{ file: File; url: string } | undefined>();
  const [asking, setAsking] = useState<
    { label: string | undefined; worded: string | undefined } | undefined
  >();
  const [note, setNote] = useState<string | undefined>();
  const [preview, setPreview] = useState<ScreenContext | undefined>();
  const [skipScreen, setSkipScreen] = useState(false);
  const lookedFor = useRef<string | undefined>(undefined);
  const heldUrl = useRef<string | undefined>(undefined);
  const sees = awareness.ambient && canSee();
  useMountEffect(() => {
    input.current?.focus({ preventScroll: true });
    return () => {
      if (heldUrl.current !== undefined) URL.revokeObjectURL(heldUrl.current);
    };
  });
  const ready = attachments.ready;
  const canSend =
    !attachments.uploading && (text.trim() !== "" || ready.length > 0 || capture !== undefined);
  const holdCapture = (file: File | undefined) => {
    if (capture !== undefined) URL.revokeObjectURL(capture.url);
    const url = file === undefined ? undefined : URL.createObjectURL(file);
    heldUrl.current = url;
    setCapture(file === undefined || url === undefined ? undefined : { file, url });
  };
  const deliver = async (message: string, picture: File | undefined) => {
    const held = ready;
    const withScreen = sees && !skipScreen;
    attachments.clear();
    holdCapture(undefined);
    setSkipScreen(false);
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
      console.error("companion: send", error);
      setNote(`Not sent: ${error instanceof Error ? error.message : "the server refused it"}`);
      setText(message);
      if (held.length > 0) attachments.adopt(held);
      if (picture !== undefined) holdCapture(picture);
    }
  };
  const take = async (
    trigger: "control" | "message",
    expect?: string,
  ): Promise<File | undefined> => {
    const look = await lookNow(trigger, expect);
    if (!look.ok) {
      setNote(notLookingWords(look));
      return undefined;
    }
    setNote(undefined);
    return captureFile(look);
  };
  const hold = (picture: File | undefined, worded: string | undefined) => {
    if (picture !== undefined) holdCapture(picture);
    if (worded !== undefined && picture !== undefined)
      setNote("Check the picture, then press Enter to send it with your message.");
  };
  const look = async (worded?: string) => {
    const decision = lookDecision(awareness.look, allowedHere);
    if (decision === "off") return;
    if (decision === "ask") {
      const screen = await screenNow(true);
      setAsking({ label: screen === undefined ? undefined : screenLabel(screen), worded });
      return;
    }
    hold(await take(worded === undefined ? "control" : "message"), worded);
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
    if (!canSend || asking !== undefined) return;
    const message = text.trim();
    setNote(undefined);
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
    setText("");
    setListening(false);
    void deliver(message, capture?.file);
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    attachments.add(event.dataTransfer.files);
  };
  return (
    <form
      onSubmit={submit}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={onDrop}
      className="companion-inset flex flex-col gap-1.5 rounded-xl p-1"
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
        <LookAsk
          label={asking.label}
          waiting={asking.worded !== undefined}
          keep={awareness.keep}
          onAnswer={(choice) => void answer(choice)}
        />
      )}
      {note !== undefined && (
        <span role="status" className="px-2 pt-1 text-meta text-muted-foreground">
          {note}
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
      <div className="flex items-end gap-1">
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

        <label className="sr-only" htmlFor="companion-input">
          {placeholder.replace(/…$/u, "")}
        </label>
        <textarea
          id="companion-input"
          ref={input}
          rows={1}
          autoComplete="off"
          aria-label={placeholder.replace(/…$/u, "")}
          placeholder={placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setListening(event.target.value.trim() !== "");
          }}
          onFocus={() => {
            setListening(text.trim() !== "");
            if (sees) void screenNow().then(setPreview);
          }}
          onBlur={() => setListening(false)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }}
          onPaste={(event) => {
            if (attachments.add(event.clipboardData.files)) event.preventDefault();
          }}
          className="max-h-24 min-w-0 flex-1 resize-none self-center bg-transparent py-1 text-body leading-snug outline-none [field-sizing:content] placeholder:text-subtle"
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="order-first rounded-full"
          aria-label="Attach files"
          data-testid="companion-attach"
          onClick={() => picker.current?.click()}
        >
          <Plus />
        </Button>
        <Button
          type="submit"
          size="icon-sm"
          className="rounded-full"
          aria-label="Send"
          disabled={!canSend}
        >
          <ArrowUp />
        </Button>
      </div>
      {sees && (
        <SendsLine
          preview={preview}
          skipped={skipScreen}
          onSkip={() => setSkipScreen((now) => !now)}
        />
      )}
      {allowedHere && awareness.look === "ask" && canLook() && (
        <AllowedLine onStop={() => forget(threadId)} />
      )}
    </form>
  );
}
