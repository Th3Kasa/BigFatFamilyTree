# BigFatFamilyTree: where things live

Family-tree web app for one extended family. Next.js 16 (App Router, React 19), Supabase (Postgres with row-level security, Auth, Storage), Upstash Redis for rate limits, Google Drive for media. Deployed on Vercel from `main`.

Global rules (for every project) live in `~/.claude/CLAUDE.md`. This repo's `CLAUDE.md` is a pointer to this file.

## Route by task

| If you are working on | Go to |
|---|---|
| Routes, layouts, route handlers, UI components | `src/app/`, `src/components/` |
| Server actions, auth, Supabase clients, graph, Drive, notify, members | `src/lib/` (actions in `src/lib/actions/`, auth in `src/lib/auth/`) |
| Next.js middleware | `src/middleware.ts` |
| Database schema, RLS, SQL tests input | `supabase/migrations/` (35 files, latest `20260606000036`) |
| Tests | `tests/smoke/` (cross-file checks) and co-located `*.test.ts(x)` next to the code |
| Planning records (milestones, redesign) | `docs/plans/` (see `docs/CONTEXT.md`) |
| Product notes | `docs/features/` |
| Ops runbooks | `docs/ops/` |
| Design spec (stable reference) | `docs/_shared/design-spec.md` |
| Scripts (Playwright runner, email template deploy, smoke routes) | `scripts/` |
| Superseded material | `_archive/` (see `_archive/README.md`) |

Stays at the repo root because tools expect it there: `package.json`, `next.config.ts`, `tsconfig.json`, `tailwind.config.ts`, `vitest.config.ts`, `eslint.config.mjs`, `postcss.config.mjs`, `public/`, `.github/`, `.claude/`, `supabase/`, `scripts/`, `tests/`.

## Commands

- `npm run typecheck`, `npm run lint`, `npm test` (Vitest, happy-dom; no live database needed), `npm run build`.
- CI (`.github/workflows/ci.yml`) runs typecheck, lint and test on every PR. `auto-merge.yml` waits for CI and the Vercel status.
- `npm run pw` runs `scripts/pw.mjs`.

## Standing rules the tests enforce

- The Supabase service-role key is used only in server code. `tests/smoke/permissions.test.ts` walks `src/` and fails if a client module uses it, or if the walk finds no files.
- Paths the smoke tests read are literal. If you move a file they read, update the test in the same change.

## Working with this repo

- Historical planning text names pre-move paths (for example `app/`, `lib/`). Leave dated records as they are.
- Do not commit `.env*` files, `node_modules/`, `.next/`, or build output.
