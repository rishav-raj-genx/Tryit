# Tryit

[Open the live demo](https://tryit-staging-iccvlh.pages.dev/)

Tryit is a place to share software projects and get feedback from people who try them. Browse recent projects, search by name or technology, and open a maker’s live demo or GitHub repository. Sign in with GitHub to publish a project, leave feedback, reply to mentions or upvote.

## Features

- Save private drafts and publish listings with a demo link, repository and up to three screenshots.
- See cached GitHub stars and follow the repository link to star it on GitHub.
- Track replies and mentions in the inbox. Explore project and maker rankings.
- Report content for moderator review.

The demo redirects to a shared staging environment. Please use local fixtures for automated tests. The app uses GitHub as its only sign-in provider. Account recovery goes through GitHub.

## Local development

Use Node.js 24.24.0 and pnpm 11.24.0.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open [localhost](http://127.0.0.1:5173). Without configuration, the UI starts with data and publishing unavailable. For a connected build, copy `.env.example` to `.env.local` and set both `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` for your own backend. Never use a service key in the browser.

The backend requires the [database migrations](supabase/migrations), [Edge Functions](supabase/functions), private screenshot storage, GitHub OAuth and an allowed application origin. The [local database harness](supabase/README.md) is for isolated tests.

## Checks

```sh
pnpm check
pnpm exec playwright install chromium
pnpm e2e --project=chromium
pnpm check
```

The browser tests use synthetic data and port 4173. The final check rebuilds the normal app and scans the output. Use `pnpm preview` to inspect that build after the tests finish.
