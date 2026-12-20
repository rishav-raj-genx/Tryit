# Supabase development

The migrations define GitHub-backed identity, listings, feedback, moderation, rankings and access policies. Edge Functions handle repository metadata, screenshots and safety reports. Keep private credentials out of version control.

## Local database checks

Use a dedicated disposable Docker environment and the pinned tooling from the [repository root](../README.md). The local configuration disables public services by default. The test harness uses synthetic data and temporary services.

```sh
pnpm db:prepare
pnpm db:start
pnpm db:test
```

Use `pnpm db:types` to regenerate database types after a schema change. Never link the disposable target to a hosted database or use a real project for reset tests.
