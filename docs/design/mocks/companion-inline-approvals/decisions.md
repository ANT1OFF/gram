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
