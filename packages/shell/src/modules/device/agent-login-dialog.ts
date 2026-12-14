import type { MessageBoxOptions } from "electron";
import type { AgentLoginFacts } from "./agent-login.ts";
import { serverWords } from "./server-words.ts";

const apart = (words: { readonly text: string; readonly unusual: boolean }): string =>
  words.unusual ? `\u2068${words.text}\u2069` : words.text;

/**
 * The dialog the app draws itself before an agent's login leaves this computer: it names the
 * server by its host and its own words, the person the app's sign-in there is for (as the server
 * answered the app itself), and the Google account the login is for, as the login read here
 * names it, never as the page says. Cancel is the default and the cancel button, so Enter and
 * Escape as it opens choose it; sending takes moving to Send login. Button 0 sends. Words with
 * letters outside ASCII are set apart in bidirectional isolates, so right-to-left letters in them
 * can't reorder the dialog's own words around them.
 */
export const agentLoginDialog = (
  facts: AgentLoginFacts,
  platform: NodeJS.Platform,
): MessageBoxOptions & { detail: string } => {
  const machine = platform === "darwin" ? "this Mac" : "this computer";
  const name = serverWords(facts.server);
  const organisation = serverWords(facts.organisation);
  const email = serverWords(facts.email);
  const person = serverWords(facts.person.name);
  const personEmail =
    facts.person.email === undefined ? undefined : serverWords(facts.person.email);
  const unusual =
    name.unusual ||
    organisation.unusual ||
    email.unusual ||
    person.unusual ||
    personEmail?.unusual === true;
  return {
    type: "warning",
    title: "Send your Antigravity login",
    message: `Send your Antigravity login to ${facts.host}?`,
    detail: [
      `Google account: ${apart(email)}, the one agy is signed in to on ${machine}.`,
      `Account there: ${apart(person)}, in ${apart(organisation)}, at ${facts.host}.`,
      personEmail === undefined
        ? `Its email there: not available. Its account id there: ${facts.person.sub}`
        : `Its email there: ${apart(personEmail)}`,
      "If that isn't you, choose Cancel and sign this app in as yourself.",
      `The server names itself: ${apart(name)}`,
      ...(unusual
        ? ["These names have characters you can't see, or letters that may look like others."]
        : []),
      "",
      "The server keeps it to run Antigravity on your Google plan in your own sandboxes there, " +
        "and any agent in them can read the short-lived tokens it gives them. It is the same " +
        `login as on ${machine}: to end it everywhere, remove Antigravity's access at Google.`,
      "",
      "Nothing has been sent yet.",
    ].join("\n"),
    buttons: ["Send login", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
};
