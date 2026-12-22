# Companion orb and cards handoff

## Approved target

Build **A Edge · Mist** from [v7.html](v7.html), board `a-edge`. Open `v7.html#a-edge` for
Approval with a draft. Choose Reply or use `v7.html?state=Reply#a-edge`. Try
`v7.html?composer=off#a-edge` for the alternate Activity route. The board uses the shared
kit, earlier CSS and v5 interaction script locally. V7 owns the final appearance.

The [decision log](decisions.md) records each change. Keep the V1 side placement, V2 orb,
V3 Mist and unboxed arrow, V5 compact row and Activity routing, V6 colour and V7 divider.
Only Mist ships in this design. Keep existing user settings.

## Build map

Paths below start at `apps/web/src/companion/`. Scope styling to the floating Companion in
`../styles/companion.css`. Use existing actions, data and focus handling.

| Mock part                                     | Gram component and responsibility                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.anchor`, `.face`, `.orb`                    | `CompanionPresence` in `companion-avatar.tsx`, `Avatar` in `companion-pebble.tsx`, `CompanionFigure` in `companion-figure.tsx`. Adapt the original [orb drawing](orb.svg) and V1 CSS eyes into an app-owned skin via `companion-skin.ts`. Preserve Mote, imported skins and saved choices. |
| `.chat`, `.history`, `.mine`, `.answer`       | `Bubble`, `Exchange` and `OwnMessage` in `companion-shell.tsx`. Keep real thread identity, target, rich content, scrolling and the existing full-chat route.                                                                                                                               |
| `.status`, `.peek`, `.drop`, `.count`         | `Peek`, `PeekView` and `UnreadList` in `companion-peek.tsx`, `useDrop` in `companion-drops.tsx` and the avatar's accessible counts. Preserve the real unread, quiet and urgency rules.                                                                                                     |
| `.approval`, `.verbs`                         | `CompanionApprovalDock` and `ApprovalCard` in `companion-approval-dock.tsx`. Retain `DockRoute`, `AskStack` and the existing decision model.                                                                                                                                               |
| `.write`, `.field`, `.more`, `.menu`, `.send` | `Say` in `companion-say.tsx`. Keep the native `#companion-input`, `Button` from `../components/ui/button.tsx`, Plus and ArrowUp. Use the existing tools disclosure for secondary actions.                                                                                                  |
| Activity and `.side`                          | `useActivityControl`, `ActivityTool` and `Peek` in `companion-peek.tsx`, `Bubble` in `companion-shell.tsx`, `SidePanel` in `companion-side.tsx` and `ActivityList` in `companion-activity.tsx`. Preserve seen keys, panel selection and fold behaviour.                                    |
| `.grip`, `.custom`, hints                     | `ResizeGrip` and `sizedStyle` in `companion-resize.tsx`, `Customize` in `companion-customize.tsx`, existing skin picker and native hints. Keep accessible names and right-click customization.                                                                                             |

## Geometry and material

- A stationary 40 × 40 px orb sits beside the top edge, 8 px away, 4 px on narrow layouts.
  Mirror with available space and preserve native anchoring, direct click, drag, drop and resize.
  Keep brightness on hover. Shift only the eyes slightly. No idle animation, tracking loop or
  motion under reduced motion or Still.
- Chat is 340 px wide with 12/16/6 px top/side/bottom padding, 10 px gaps and a soft 26 px
  radius, 14 px at the orb corner. Minimum 280 × 200 uses 6/10/6 px padding and 4 px gaps.
  Let real content and saved dimensions set height. Scroll history first. At minimum with
  approval, prioritise the request, actions and draft over history.
- Preserve the UI family, weights and text scale. At 100%, use 13 px for the draft,
  placeholder and regular reply, 12 px for compact replies, user text, topic, status,
  approval and Activity rows. Follow V7 relative sizing, including 16.25/15 px at 125%.
- Mist uses a fine edge, neutral ink, 90% tint and in-app blur (22 px, 145% saturation)
  where supported. See V7's local `--iris`, `--action`, `--user` and `--wash` mixes.
  Keep the user's bubble periwinkle, approval inset quieter and primary action and ready
  arrow blue. Keep approvals free of amber, including marks, without changing global status colours.
- A transparent native window cannot blur other apps. Use the readable tinted fill alone
  there and honour saved opacity, solid surfaces, reduced transparency, increased contrast
  and forced colours. Never sample the screen for glass.
- **Divider** spans the entire V5 composer, 316 px at 340 and 268 px at 280. Anchor a
  1 px pseudo-element to both edges at the top of the form. Use the local hairline ink,
  centred `scaleY(0.5)`, no mask, horizontal inset, fade or focus thickening. Keep the
  strong caret, visible button focus and high-contrast field outline.

## Behaviour to preserve

- Reply, Working, Approval, Failed, Quiet and Rest keep their distinct signals. Unread stays
  in the header. Retain status hover, click, keyboard and touch disclosure. Quiet suppresses
  unsolicited interruptions. Keep failure, privacy, listening and sharing indicators truthful.
- One bottom row has 44 px More and Send targets with the editable draft between. Align both
  with the last line. Grow upward, then scroll. Hide the arrow until the real `canSend`
  allows sending. Keep its slot stable and accessible name Send. Keep `sendKey` for Enter,
  Shift+Enter, platform Mod+Enter, IME and repeat handling. Keep attachments, dictation,
  explicit destination when needed, consent, skip, retry and draft recovery.
- Remove the pinned Activity path beside More and the standalone footer fallback, including
  reserved space, dots and icons for fresh or folded work. Use one Activity action in More
  whenever available, or inside the status peek without a composer. No top-right shortcut.
  Avoid duplicating an open panel. Escape closes the disclosure or returns from Activity.
  Restore the draft, selection, caret and focus, or the status button without a composer.
- Keep the approval dock above the composer with explicit source, purpose, command, scope,
  consequences and distinct decisions. Keep all production variants, queue controls,
  `ARM_MS` (500 ms), repeat suppression, confirmation, stale and pending guards, focus
  restoration and receipts. Enter in the composer must never decide an approval.

## Scope and verification

The synthetic search exchange, single test approval, mock consent, sample labels and timing
illustrate layout. No unresolved placeholders. Preserve production content and safeguards even
when absent from the example. Native controls, system fonts, real text wrapping, window fitting
and longer lists may vary. Leave preview controls, backdrop, query switches and fixture logic
in the mock. Avoid runtime imports from docs.

Compare Approval and Reply at 1280 and 390 px in both themes, 100% and 125% text, 340 px and
280 × 200 with a multiline draft. Check the focused divider at 1× and scaled pixel densities,
key and pointer send, Activity return, no-composer access, approval guards, hover, quiet,
resize, reduced motion and solid fallback. Verify actual native and in-app rendering in the build.
