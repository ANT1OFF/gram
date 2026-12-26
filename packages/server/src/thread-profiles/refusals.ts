import { InvalidState } from "@gram/contracts";

/** What a caller hears while the hosted features are off. */
export const PROFILES_OFF =
  "Starting a thread from a profile is one of the hosted features, which are off here.";

/** What a caller hears for a placement on this machine: `on` names a joined one. */
export const NAME_A_MACHINE = "Name a joined machine to place the thread on, or none.";

/** Turns a start or a move down with a sentence its caller reads. */
export const refuse = (message: string) => new InvalidState({ message });

/** What a thread id given by a caller looks like. */
export const SUPPLIED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
