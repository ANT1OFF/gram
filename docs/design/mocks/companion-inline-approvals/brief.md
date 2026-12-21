# Gram Companion: inline approvals

Written by the design-brief skill before the first version. Keep it short; it is what the mock is
checked against.

## Problem

In the user's words: "for the companion i want cards in chat for approvals instead of on the side.
We might have to build nicer cards but need to be efficient."

Today an approval reaches the companion as a card in the ask stack at the top of the chat
(`companion-asks.tsx`). Clicking it swaps the whole chat, composer included, for the Decide sheet
(`companion-decide.tsx`): the question in large type, the command, then Allow once and Deny. That
takes two clicks and a view change per approval, and it hides what you were reading. It also loses
an unsent draft. The composer's text is local state in `Say`, which unmounts while the sheet is
open; an earlier assessment of the companion reproduced this, and the same loss on
collapse. The sheet drops "Always allow this rule…" (an `open` action), so keeping a rule needs
full Gram.

## Who and where

The person using the Gram Companion on the desktop: a 340 px chat (`w-85`, at most 576 px tall)
beside the avatar. Its exchange shows the orchestrator's thread. Approvals come from the
orchestrator, from its workers, and from other followed workspaces when the companion follows
them all.

## Reference

The user liked an inline decide step from an earlier, unrelated mock and asked for the same in
the companion. This mock carries that interaction into Gram's own theme: an origin line ("Fix
login redirect · Approval"), one plain question as the card's title, one sentence of context, then
Allow once and Deny on the card, in the chat. Gram adds the exact command under the title, because
an approval here gates a real tool call. The question is the tool's own description; without one
it is "Run this command?", the sheet's current title.

## Must show

- An approval as a card in the chat with Allow and Deny on it. No view change.
- Its origin: the thread (worker or Orchestrator), then the workspace when the companion follows
  several, then "Approval" in the needs-you colour.
- The exact action, `approvalSubject` (command, path or URL), never paraphrased. Also the extras
  the same Allow covers (cwd, timeout), the agent's own description, and "× 3" for a group.
- Its actual verbs from `ask-model.ts` / `request-model.ts`: Allow once (or "Allow 3 once"),
  Always allow this rule… (two steps, the rule shown before it is kept, only when
  `canAlwaysAllow`), and Deny. The limit pause asks "Pause until 14:00" and "Keep going". An
  approval that `mustReadDetails` gets Open in Gram only, never Allow.
- A long command: clamped to four lines with the line count, the whole of it one click away in
  place, and no sideways overflow.
- Several pending from different agents, each with its origin and one action surface (no second
  copy at the top).
- After: answered here (receipt line), answered elsewhere, no longer waiting, and a failed send
  (Retry).
- A partly typed draft ("and check the phone lay") staying in the composer through every state.

## Keeps (for the build)

- **The draft.** Answering inline never touches the composer. Its text, caret and selection stay,
  and focus goes back to it after a verb is clicked if it had focus before. The draft is held
  above the transient panel, in memory, per account and target thread (assessment priority 1). It
  survives answering, opening full detail and backing out (Back or Escape), collapsing the
  companion, and changing target. A failed send stays recoverable on its own thread, apart from
  newer edits. Drafts are never persisted to disk or sent through setup relay.
- **The current request holds still.** A second arrival never replaces, moves or re-focuses the
  card in front of you. In A it lands below the newest, and while the pointer is in the chat or
  you have scrolled up, the list doesn't scroll; "1 new approval below" appears instead. In B the
  count grows ("1 of 2") and the current card stays. In C the group's count grows and rows keep
  their order (`useHeldOrder`). Each card is keyed by its ask key.
- **No answer from hover or typing.** No number-key shortcuts in the companion: the composer
  usually has focus. Tab to a verb and Enter or Space works. A card that appears or moves under a
  resting pointer takes no click for 500 ms.
- **The large Decide sheet stays only for full detail.** Questions with pictures, plans, and
  multi-question asks keep it. An approval's details, long command and always-rule open in place
  on its card. An approval that must be read in full goes to Open in Gram, as today.
- **Permissions unchanged.** Same verbs, same two-step Always, same `mustReadDetails` and
  `allowWithheld` rules, every answer through `useNeedsYouActions`. Nothing is pre-selected and
  nothing implies a choice.

## Out of scope

- Questions, plans and waits: they keep the stack and the Decide sheet for now.
- The full app's thread cards and the Inbox.
- The side panel (screen, preview, mock tabs), Focus, nudges, the avatar and the drops.
- Changing what an approval allows, its scopes or its word set.

## Clicks and space (340 px chat)

|                   | Allow or Deny                             | N waiting                       | Always allow                  | While waiting                                                           | Draft |
| ----------------- | ----------------------------------------- | ------------------------------- | ----------------------------- | ----------------------------------------------------------------------- | ----- |
| Today             | 2 (card, verb) and a view swap            | N + 1                           | not offered (full Gram)       | 44 px stack card, then a 576 px sheet over the chat                     | lost  |
| A In the exchange | 1                                         | N, plus 1 to jump to the oldest | 3 (Details, Always…, confirm) | about 130 to 160 px per card in the history, folding to a 20 px receipt | kept  |
| B Docked          | 1, auto-advances                          | N, no scrolling                 | 2 (Always…, confirm)          | 150 to 190 px fixed dock above the composer                             | kept  |
| C Compact rows    | 1; 2 for a clamped command (Review, verb) | N                               | 3 (chevron, Always…, confirm) | 32 px group head plus 70 to 90 px per row                               | kept  |

## Open questions

- Which layout: A In the exchange, B Docked above the composer, or C Compact rows. Default: A.
- Assumed: the top ask stack keeps questions and plans. Approvals show there only as a count chip
  that scrolls to the oldest waiting card, with no verbs, so the card is the one place to act.
- Assumed: no invented risk labels. Gram has no risk classifier, so risk is what the request
  carries: where it runs (checkout, another machine), its extras, and the agent's description.
- Assumed: "Always allow this rule…" sits behind Details in A and C, keeping the card to two
  buttons in 340 px. B has room for it on the card.
- Assumed: a clamped command keeps Allow enabled in A and B, as today's scrolled box does. C won't
  offer Allow on a row whose command is cut short; its row says Review.
- Assumed: keyboard reach is Tab from the composer's previous focusable, and Escape on a card
  returns focus to the composer. A dedicated key to reach the oldest card is `[KEY]`, left open.
