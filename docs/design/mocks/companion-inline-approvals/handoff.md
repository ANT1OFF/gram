# Gram Companion inline approvals: handoff

Approved on 2026-12-21 (Q15, the user picked B Docked). Build from this file, the approved page and
`brief.md`. A deviation from them is a line in `decisions.md` in the build's pull request, never a
silent change.

## Target

`v2.html#b-docked`, the one board, in all twelve states:

| State      | What the build must show                                                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| `one`      | One approval docked above the composer: origin · Approval, time, question, exact command, facts, verbs.  |
| `always`   | The Always confirm step: the rule shown above the verbs, then Always allow this rule, Back and Deny.     |
| `arrival`  | A second approval arrived. The card in front is unchanged; only the stepper reads 1 of 2.                |
| `advanced` | The first was answered: its receipt in the exchange, the next card in place with its verbs still arming. |
| `several`  | Four waiting from two workspaces; the first is a group of 3 with Allow 3 once.                           |
| `pause`    | The limit pause ask: Pause until 16:00 and Keep going.                                                   |
| `review`   | An approval that must be read in full: Open in Gram only.                                                |
| `long`     | A 12-line command clamped to 4 lines, with Show all 12 lines.                                            |
| `expanded` | The whole command; the card's body scrolls and the verbs stay where they were.                           |
| `keys`     | Keyboard focus on Allow once; the composer keeps its draft without focus.                                |
| `stale`    | The worker stopped while its card was in front: "No longer waiting", Dismiss, and no auto-advance.       |
| `after`    | Receipts in the exchange; a failed send stays in front with an alert, Retry and Deny.                    |

The partly typed draft "and check the phone lay" is in the composer in every state, and must be in
the build's too.

## Decisions that hold

- B Docked: one approval at a time between the exchange and the composer, stepped with 1 of N.
  A and C are dropped.
- The card follows the inline decide pattern in Gram's theme: origin line, plain question,
  exact command, verbs on the card.
- Approvals leave the top ask stack and the Decide sheet in the companion. The dock is the one
  place to answer them there. Questions, plans, waits and failures keep the stack and the sheet.
- Everything under Safeguards, Draft and focus, and Keyboard below.

## Real allowed actions

Every verb comes from `askOf` (`orchestration/ask-model.ts`) and the word set in
`thread/request-model.ts`. The dock adds no verb and renames none. Every answer goes through
`useNeedsYouActions` (or `useRespond` for Always), so it clears in Gram, the Inbox and the phone
at once.

| Approval                                         | Verbs, in order                                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| One request, `canAlwaysAllow`                    | Allow once (filled), Always allow this rule… (outline), Deny (ghost)                                  |
| Always confirm (after Always allow this rule…)   | Always allow this rule (outline), Back (ghost), Deny (ghost). Allow once returns with Back.           |
| One request, no Always (scopes or no rule)       | Allow once, Deny                                                                                      |
| A group of n (`ask.count > 1`)                   | Allow n once, Deny. "× n" after the command. Never Always, as `askOf` already rules.                  |
| `allowWithheld` / `mustReadDetails`              | Open in Gram only. Never Allow from the dock.                                                         |
| Limit pause (`limitPauseAsk`)                    | Pause until HH:MM (filled), Keep going (outline)                                                      |
| A send that failed                               | Retry (filled, repeats the verb that failed), Deny                                                    |
| No longer waiting (stale, or answered elsewhere) | Dismiss (ghost). The line says why: "No longer waiting: <thread> stopped." or "Allowed once in Gram". |

Always needs one change in the model. In `askOf`, "Always allow this rule…" is an `open` action
that opens Gram, and `companion-decide.tsx` filters it out. The dock answers it in place, the way
`ApprovalCard` does: the first press shows `alwaysRules(request)` (the `AlwaysRuleLines` text), and
the second responds `{ kind: "approval", decision: "allow", scope: "always" }`. Add that as an
`AskAction` (for example `{ kind: "group", decision: "allow", scope: "always" }`) beside the open
one. Leave the Inbox's open behaviour alone.

## Safeguards

- **Nothing answers from hover or typing.** No number keys (1, 2, 3) in the companion. Verbs act
  on click, or on Enter or Space when focused.
- **The verbs never move under a click.** The dock is anchored to the composer and grows upward
  only. Past 62% of the chat's height, its body scrolls and the verb row stays put. A wider
  window may wrap Deny onto a second row (390 px), but nothing reflows while you point.
- **Arming.** A card that comes into place (after an answer, a step with the arrows, or a later
  arrival while the dock was empty) and the Always confirm button take no click for 500 ms. Their
  verbs carry `aria-disabled` and show disabled until then. With motion, they fade in over the
  same 500 ms. In the check, a double click on Allow once answered one approval, and the second
  click on the next card's Allow once (same spot, y 736) did nothing.
- **Arrivals never replace the card in front.** A new approval joins the end of the list and the
  count grows. The key of the card in front is held in state, never recomputed from the list's
  order. If that card is answered elsewhere or goes stale, it stays in front showing why, with
  Dismiss, until the person moves on.
- **The exact action is always on the card.** The command, path or URL is shown in full (clamped to
  4 lines with its line count, Show all in place), with `extras` (cwd, timeout) and the machine
  when it isn't this one. No paraphrase replaces it, and no risk label is invented.
- **Permissions unchanged.** Same scopes, same two-step Always, same `allowWithheld` and
  `mustReadDetails` rules. Nothing is pre-selected and no button is primed. A pending answer uses
  `Button`'s `pending` and `pendingLabel`.

## Draft and focus

This fixes the draft loss an earlier assessment of the companion reproduced (its priority 1).

- Lift the composer's text and its pending send out of `Say`'s local state (`companion-say.tsx`)
  into a store above the transient panel (`companion-store.ts` or a sibling). Keep it in memory
  only, keyed by account and target thread.
- The draft and caret survive answering in the dock, stepping, Escape from the dock, opening Open
  in Gram and coming back, collapsing and reopening the companion, the Decide sheet for a question,
  and a target change and back.
- A failed send stays recoverable on its own thread, apart from newer edits. Never persist drafts
  to disk, never send them through the setup relay, and never retry by itself.
- Answering doesn't take focus from the composer for longer than the click. If the composer had
  focus before the verb was pressed, focus and the caret go back to it. If the person tabbed into
  the dock, focus moves to the next card's question, or to the composer when none is left.

## Keyboard

- Tab order: exchange, then the dock (question, Show all when shown, Previous, Next, the verbs
  left to right), then the composer. Shift+Tab from the composer reaches the dock's last verb.
- The question is a focus target (`tabindex="-1"`) that stepping and answering move focus to when
  focus was already in the dock. It never takes focus by itself.
- In the dock, Left and Right step between approvals when focus is on the stepper. Escape returns
  focus to the composer with the caret where it was, and answers nothing.
- Enter and Space press the focused verb only. Number keys do nothing.
- The dock is `role="group"`, labelled by its question. Its count is announced politely ("2
  approvals waiting") without moving focus.

## Parts

| Mock part                    | Becomes                                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `.dock` and `.ap`            | New: `CompanionApprovalDock` in `apps/web/src/companion/`, rendered in `Bubble` between `Exchange` and `Say`. |
| `.btn` primary, plain, ghost | `components/ui/button` (`default`, `outline`, `ghost`; `size="sm"`).                                          |
| `.stepper`                   | `Button size="icon-sm" variant="ghost"` with `ChevronLeft` and `ChevronRight`, as in `companion-decide.tsx`.  |
| `.cmd`                       | The command block of `companion-decide.tsx` (`companion-inset`, mono, `whitespace-pre-wrap break-all`).       |
| `.cmd.clamp` and Show all    | New: a 4-line clamp with the line count. Use `collapsible` for the open state.                                |
| `.rule`                      | The Always preview's lines from `alwaysRules` and `AlwaysRuleLines` in `request-model.ts`.                    |
| `.receipt`                   | `approvalReceipt` and `approval-receipt.tsx`'s words, as a quiet line in the exchange (`text-meta`).          |
| `.alert`                     | The `useAskStackStore` problem line of `companion-decide.tsx` (`role="alert"`, `text-destructive`).           |
| `.needs` "Approval"          | `text-status-needs`, the companion's `KIND_WORD.approval`.                                                    |
| `.say`                       | The existing `Say`, with its draft lifted as above.                                                           |

Also change:

- `companion-asks.tsx`: `AskStack` leaves out approvals (`kind === "approval"`).
- `companion-avatar.tsx` and `companion-drops.tsx`: an approval's drop, away card or hint opens the
  chat with that approval in front of the dock, not the Decide sheet.

## Deviations allowed

- Real text lengths, real thread and workspace names, the real tool description as the question,
  and the machine marker from `MachineMarker`.
- Platform focus rings and the look's motion curves.
- Not without asking: the dock's place, the verbs' order and styles, the stepper, the
  states above, the arming, the draft rules, or adding an approval surface anywhere else in the
  companion.

## Gaps

- The question line: the tool's own description where the request has one (`request.title`, the
  Bash tool's `description` input, `appToolSummary`). Otherwise use "Run this command?", the Decide
  sheet's current title. Check which requests carry a description before building.
- The `AskAction` for Always in place (above). It changes a shared model, so it needs an
  independent review.
- The arming time (500 ms) and the dock's height cap (62%) are mock values. Tune them on the real
  window, and record the change.
