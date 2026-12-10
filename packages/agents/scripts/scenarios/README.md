# Offline agent scenarios

[Up: agent architecture](../../ARCHITECTURE.md) · [Testing](../../../../docs/VERIFICATION.md)

Run `node packages/agents/scripts/generate-fixtures.mjs` from the repository root.
This is the canonical entry point for the Claude scenarios and the invented errors. It reads only
checked-in scenario definitions and writes the corresponding fixtures. The scripted Codex and
executable child inputs have their own owners.

Each JSONL source line defines one output row, a literal row or a copy of an earlier one with
edits; the generator's loop is the format. Copying avoids duplicating large initialization frames;
it does **not** deduplicate the emitted event stream. Edit these sources,
then regenerate, rather than changing generated fixture files alone.

The identities, paths, reasoning, prose and connector/plugin metadata are invented. Tiny chosen commands, questions, codewords,
colours and image payloads are deliberate scenario inputs. Public Claude model
identifiers exercise model rates/context accounting; their presence does not claim a
developer's model availability or entitlement. Numeric usage/cost/timing values and SDK
event topology are test inputs, not current pricing or performance measurements.

A scenario's file name says what it keeps; the tests that read its fixture are its consumers.
Identity mappings preserve equality and inequality across messages, tool calls, requests,
tasks, parent/child lanes, notes and multiple files. Tests keep exact paths/IDs as invented
constants, and compaction's negative assertion names the invented analysis text it must strip.
These tests qualify offline replay semantics, not real
account access, future CLI versions or exhaustive confidentiality.
