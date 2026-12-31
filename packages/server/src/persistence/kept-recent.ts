const FOR_MS = 120_000;
const CHARACTERS = 64_000_000;

/**
 * The writes a store confirmed lately, as they were sent. A database that is replaced by its copy
 * can go back by the last few, and then they are sent again.
 */
export class RecentWrites {
  readonly #sent: Array<{ readonly number: number; readonly body: string; at: number }> = [];
  #characters = 0;

  add(number: number, body: string): void {
    this.#sent.push({ number, body, at: Date.now() });
    this.#characters += body.length;
    this.#forgetBefore(0);
  }

  /** Lets go of what every copy has by now. Only while the store is known to have it all. */
  forgetOld(): void {
    this.#forgetBefore(Date.now() - FOR_MS);
  }

  #forgetBefore(before: number): void {
    let old = 0;
    for (const { at, body } of this.#sent) {
      if (at >= before && this.#characters <= CHARACTERS) break;
      this.#characters -= body.length;
      old += 1;
    }
    this.#sent.splice(0, old);
  }

  /** Every write after `number`, in order, to be sent now; nothing when one of them is no longer held. */
  after(
    number: number,
  ): ReadonlyArray<{ readonly number: number; readonly body: string }> | undefined {
    const found = this.#sent.filter((each) => each.number > number);
    if (found[0]?.number !== number + 1) return undefined;
    for (const each of found) each.at = Date.now();
    return found;
  }
}
