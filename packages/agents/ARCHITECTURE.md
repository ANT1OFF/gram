# Agent package architecture

[Up: Gram architecture](../../docs/ARCHITECTURE.md) · [Agent permissions](../../docs/AGENTS_AND_FEATURES.md)

Adapters run the developer's installed agent CLIs, the harnesses `AgentKind` names
([agent-kind.ts](../contracts/src/agent-kind.ts)), with their own logins; explicitly
configured gateways remain optional.
Shared utilities discover and execute CLIs without choosing authentication.
This page owns package implementation navigation; permission/support qualification
belongs to the linked product guide.

## Internal owners

[cli](src/cli) discovers and runs CLIs and caches what it finds, and each harness has a folder
of its own under [src](src), [acp](src/acp) holding the ACP harness; each file's header says what
it owns. Adapter sessions and shared servers own provider protocol, approvals, event
ordering/cancel, child/routing ownership and retention; authentication environment filtering stays
adapter-specific.

Do not merge resource owners merely because counters look alike. Codex retention
also covers RPC routing, managed holds and generated gateway files. Preserve held
siblings, last-release shutdown, replacement-child identity and startup-failure
cleanup. The [Codex thread fence](src/codex/thread-ownership.ts) requires observed
owning-child exit, including for cached-child reopen; listeners/unsubscribe or
`thread/closed` are insufficient writer-release proof. This is distinct from the
shared child-retirement lease.

## Fixtures

[Offline scenario guidance](scripts/scenarios/README.md) owns generation commands,
consumer relationships and invented replay semantics. Production child-protocol
fixtures cover discovery/consent/approval/cancel/resume without paid accounts.
Generated Codex bindings have their own version qualification; regeneration is
not verification.

Native thread-writer closure, future CLI
versions, live-provider/Windows behavior and exhaustive security remain separate
checks as described in [verification](../../docs/VERIFICATION.md#protocol-native-and-live-checks).
