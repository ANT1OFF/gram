let holders = 0;

/**
 * Something floating over the page (the companion) holds the keyboard while focus sits on the
 * page's body, so a plain key there is not the page's: nothing on the page answers it. Returns the
 * release, safe to call more than once.
 */
export function holdBodyKeys(): () => void {
  holders += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holders -= 1;
  };
}

/** Whether a plain key pressed with focus on the page's body belongs to something over the page. */
export const bodyKeysHeld = (): boolean => holders > 0;
