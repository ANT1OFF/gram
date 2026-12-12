# Working on Gram

- Never read `.env` files, key files or credential stores, and never put secrets, environment
  dumps or boot URLs in logs, commits or pull requests.
- Keep gateways opt-in, subscription credentials isolated, helper context consent separate per
  provider and scope, and approval and ownership boundaries intact.
- Never weaken or remove a test, assertion, skip, timeout or permission guard to get a pass.
- Push a feature branch, never `main`. Risky, cross-cutting or security-sensitive changes get an
  independent review before they merge.
- Checks: `bun run check:scaffold`, `bun run lint`, `bun run typecheck`, `bun run fmt:check`,
  `bun run test <files>`; `bun run check` is the full check.
- Choose checks from the [verification matrix](docs/VERIFICATION.md#task-verification-matrix).
- For UI work, follow [DESIGN.md](DESIGN.md).
