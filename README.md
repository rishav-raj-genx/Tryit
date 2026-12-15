# Tryit

Publish a project, find someone to try it and get actionable feedback. Tryit will host listings and discussion; makers host their products elsewhere.

**Current status:** Phase6 / **6E, G6 and E6 PASS locally**. Report/removal/private notice/review/restoration, direct takedown, current admin authority, independent restrictions, media expiry and restricted account closure pass. Repaired maker-profile refresh on visibility return and strengthened cache/API and concurrent decision checks. **375 units, 1006 SQL assertions and 264 browser cases** pass, plus full native integration. Cold bootstrap, fresh evidence setup and feed-return focus are repaired; current checks are linked in STATE. Hosted/legal/release gates remain open. See [P6 closeout](docs/audits/P6.md#phase6-closeout) and [STATE](STATE.md).

- [Build guide and Run rules](prompts.md#run-rules): product contracts, phase prompts and evaluations.
- [Implementation plan](plan.md): planned architecture, permissions, migrations, requirement traces, acceptance/recovery gates and all remaining prompts.
- [Operations and feasibility](docs/operations.md): dated provider research, parent reuse, open proofs and account/launch dependencies.
- [Current handoff](STATE.md) and [Phase 0 audit](docs/audits/P0.md): observed evidence, unresolved risks and exact next prompt.

Target launch: **15 January 2027, India time**, conditional on release evidence and authorization. Budget: **₹0 setup and recurring**. The local shell uses React, strict TypeScript, Vite and pnpm. A local synthetic Supabase database is configured. Cloudflare Pages and hosted Supabase remain unconfigured.

Public browsing is implemented against the local repository contract. Members and admins sign in only with GitHub, which creates the account directly. Members can choose a non-unique display name; profiles show their current GitHub username and stable GitHub account ID. No email/phone collection, separate handle, required onboarding or product age gate. No payments, product hosting, campus features or automatic GitHub stars. Actual provider eligibility, remaining identity/content retention and live proofs remain gated in operations.

## Local web shell

Use Node **24.24.0** (`.node-version`) and pnpm **11.24.0** (`packageManager`). With fnm installed:

```sh
fnm use 24.24.0
pnpm install --frozen-lockfile
pnpm dev
```

Open `http://127.0.0.1:5173`. `pnpm typecheck` checks both browser and Vite configuration types. `pnpm build` typechecks and creates `dist/`; `pnpm preview` serves it at `http://127.0.0.1:4173`. Both servers use strict ports and loopback only. Production runtime notices are included in `dist/THIRD_PARTY_NOTICES.txt`.

The configured app reads public projects, detail and maker profiles; Publish opens private saved projects and drafts. No sample projects or invented metrics ship. The unconfigured build reports unavailable data and publishing. `pnpm check` runs lint, types, units, build and a private-material signature scan. `pnpm e2e` adds built-output keyboard/mobile, route, cache and CSP checks across three browsers. See [foundation setup](docs/foundation.md) for local env examples, dedicated runtime prerequisites, `db:prepare`/`db:start`/`db:test`, generated types, recovery and CI boundaries. DB resets reject unknown or linked targets. The test DB contains synthetic fixtures only; never put real data there.

**Next: 7A · Recheck moderation and freeze scoring examples.** Independently rerun direct takedown/restore before scoring. The [plan](plan.md) explicitly requires7E to recheck every-period project/maker leaderboards, history, profile badges/tiers and award replacement after report-led and direct actions, independent restrictions and closure. [Privacy/review contract](docs/privacy-retention.md) retains unresolved legal/contact/provider gates.
