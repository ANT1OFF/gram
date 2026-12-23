import { useRef, useState, type RefObject } from "react";

import { useSubscription } from "@/lib/effects";

const NEAR = 8;

/** Where a reply too tall for the scroller starts, so it reads from its first line. */
export const newestReplyTop = (scroller: HTMLElement): number | undefined => {
  const last = scroller.lastElementChild;
  if (!(last instanceof HTMLElement) || last.dataset["reply"] === undefined) return undefined;
  if (last.offsetHeight <= scroller.clientHeight) return undefined;
  return (
    scroller.scrollTop + last.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 4
  );
};

export interface ChatFollow {
  /** Something came below while the person reads further up. */
  readonly fresh: boolean;
  /** To the newest message, and follow it again. */
  toNewest(): void;
}

/**
 * Keeps a chat on its newest message as it grows, until the person scrolls back to read: then what
 * comes only says so (`fresh`) and never moves the page under them. A message of their own
 * (`data-own`) brings them back down. Every message is a direct child of the scroller.
 */
export function useChatFollow(scroller: RefObject<HTMLElement | null>): ChatFollow {
  const [fresh, setFresh] = useState(false);
  const toNewest = useRef<() => void>(() => undefined);
  useSubscription(() => {
    const element = scroller.current;
    if (element === null) return undefined;
    let following = true;
    let placed = element.scrollTop;
    const place = () => {
      if (!following) return;
      element.scrollTop = newestReplyTop(element) ?? element.scrollHeight;
      placed = element.scrollTop;
    };
    const follow = () => {
      following = true;
      setFresh(false);
      place();
    };
    toNewest.current = follow;
    const onScroll = () => {
      if (Math.abs(element.scrollTop - placed) < 2) return;
      placed = element.scrollTop;
      following = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR;
      if (following) setFresh(false);
    };
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    const watchAll = () => {
      for (const child of element.children) sizes.observe(child);
      place();
    };
    const added = new MutationObserver((changes) => {
      const newest = element.lastElementChild;
      const came = changes.some((change) => [...change.addedNodes].some((node) => node === newest));
      if (came && newest instanceof HTMLElement && newest.dataset["own"] !== undefined) follow();
      else if (came && !following) setFresh(true);
      watchAll();
    });
    added.observe(element, { childList: true });
    element.addEventListener("scroll", onScroll, { passive: true });
    watchAll();
    return () => {
      sizes.disconnect();
      added.disconnect();
      element.removeEventListener("scroll", onScroll);
    };
  }, [scroller]);
  return { fresh, toNewest: () => toNewest.current() };
}
