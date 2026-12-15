# Disposable local SQL foundation

This directory contains the canonical TOML, M01/M02 migrations, rollback-only SQL fixtures and value-free env example. CLI state and actual env files are ignored. Auth/API remain disabled in the canonical TOML. Guarded tests temporarily run the pinned Auth migration/policy subset, then remove it; the activation overlay is an example only. Public profiles contain only the display name and trusted GitHub ID/username; private mappings/status/roles have no client grants.

Use the pinned `pnpm db:prepare`, `pnpm db:start`, `pnpm db:test` and `pnpm db:types` wrappers from the checkout root. Never link this test target or run a raw destructive command. See [foundation prerequisites and recovery](../docs/foundation.md) and [P1 evidence](../docs/audits/P1.md#checkpoint-1c).
