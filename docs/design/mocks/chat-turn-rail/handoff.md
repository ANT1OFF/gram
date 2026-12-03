# Chat turn rail: handoff

## Target

[v1.html](v1.html), board **A Fisheye**, in its rest, hover and focus states, for the 64-turn and
3-turn threads, light and dark.

## Decisions

From [decisions.md](decisions.md):

- A Fisheye was picked over B Scrubber and C Outline.
- The build leaves out the brighter "in view" ticks, so scrolling re-renders only the two marks
  that hand over the current turn.
- The hover card is Gram's tooltip (`Hint`): the prompt's title, cut after two lines, then
  "Prompt 41 of 64" ("… loaded" while earlier history isn't loaded), or "Chapter".

## Parts

| Mock                          | Code                                                                    |
| ----------------------------- | ----------------------------------------------------------------------- |
| `.rail`                       | `ConversationRail` in `apps/web/src/thread/table-of-contents.tsx`       |
| `.tick`, one 8 px step        | `RailMark`'s button (`data-rail-mark`), `railMarkClass`                 |
| the fisheye and current tones | `[data-rail-mark]` rules in `apps/web/src/styles/globals.css`, CSS only |
| `.preview`                    | `Hint` (`components/hint.tsx`, the tooltip) with a two-line label       |
| `.earlier` chevron            | the existing "Load earlier prompts and chapters" button, unchanged      |

## Deviations allowed

Tick lengths and tones may follow the theme's tokens; the 8 px pitch, the two neighbours each side
that grow, the accent on the current turn and the hover card's two lines may not change without
asking.

## Gaps

None: the mock's prompts are synthetic, and the build uses the prompts' own titles.
