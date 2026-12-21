# Gram Companion inline approvals: decisions

One line per review round: what was asked, what changed, in which version. The mock-review skill
keeps this; the build reads it with the approved version.

- 2026-12-21, v1: three directions beside today's flow. Folded in the inline decide pattern
  (origin · Approval, plain question, the exact command, Allow once and Deny) and the assessment's
  draft-loss finding (the draft stays in the composer in every state).
- 2026-12-21, v2 (Q15): the user picked B Docked, which approves its placement and direction. A
  and C are dropped. v2 develops B only. The verbs sit at a fixed place above the composer, and
  the card grows upward with its body scrolling past 62% of the chat. A card that moves into place
  (after an answer, a step or the Always confirm) takes no click for 500 ms. A second arrival only
  raises the count. A stale card stays in front with Dismiss and never moves on by itself. New
  states: group (Allow 3 once), the limit pause, must-read (Open in Gram), expanded long command,
  keyboard focus and stale. During the Always confirm, Allow once steps aside so the row fits 340
  px, and Back brings it back. Checked at 1280 and 390 px, dark and light, in all 12 states: no
  overflow. A double click on Allow once answered one approval only. Approved as v2.
- 2026-12-21, build: v2 built as `CompanionApprovalDock`. Deviations from the handoff, each for a
  reason the real code gave:
  - Always in place is a helper, `alwaysInPlace(ask)` in `ask-model.ts`, not a new `AskAction`.
    The Inbox, the ask stack and the Board switch on action kinds, so a new kind would have shown
    there too. The model still lists Always as the `open` action; only the dock answers it in
    place, after checking the live request again (one request, a rule, `always` in its scopes, no
    `allowWithheld`, nothing to read in full).
  - The dock's height cap is `min(22rem, 62%` of the chat's own cap`)`. The real chat has no fixed
    height, so 62% of it would mean nothing.
  - A card arms whenever it comes into place, also when the chat opens on it, not only after an
    answer, a step or an arrival.
  - Allow once is held for the Inbox's usual undo time before it is sent, as everywhere else in
    Gram. Its receipt shows a dashed mark until then. A send that fails comes back right after the
    card in front rather than replacing it, its receipt reads "Not sent" with Show, and it is in
    front when nothing else waits. Always uses `respond` directly and shows "Saving…" while it goes.
    The companion window has no Inbox to take a held answer back, so the held receipt has Undo, and
    each receipt keeps what became of it (held, sending, sent, not sent, taken back).
  - A stale card says "answered or withdrawn elsewhere", "<thread> stopped" or "it changed while it
    waited", and one that only left this view (another workspace, put off for later) says it still
    waits in Gram. The dock can't know what another surface answered, so it never says "Allowed
    once in Gram".
  - A card is the request as it is shown: its ids, its `shown` key and what it says. A request the
    agent puts up again under its id is a new card, so the old one goes stale and nothing armed or
    confirmed for it carries over.
  - Retry repeats an answer only on the exact card it was given on. When a send fails after the
    request was put up again or its group changed, the card says so and offers its usual verbs,
    armed, rather than Retry: consent is never carried to something the person didn't see.
  - The Always confirm takes a fresh press. Its first press moves focus to the rule, and a held,
    repeating Enter or Space never confirms.
  - Answering the last card moves focus back to the composer, and the composer ignores a repeating
    Enter, so a key held through the answer never sends the draft. A fresh Enter still sends it.
  - The handoff's Retry on a failed limit pause is left out: pressing the verb again is the retry.
  - At 340 px, Allow once, Always allow this rule… and Deny wrap Deny onto a second row with the
    standard small buttons.
  - The avatar and the drops still ask for the decision sheet. The chat sends an approval's key to
    the dock instead, so `companion-avatar.tsx` is untouched.
  - The agent's description shows under the title only when it says more than the title.
