# Plugin & Tool Registry

Maintained by tech-curator. All additions require Alfred's explicit approval.

## Approved Tools

### MCP Servers
| Tool | Purpose | Last Audited | Alfred Approval |
|------|---------|--------------|-----------------|
| Supabase MCP | DB, migrations, RLS, edge functions | — | Pre-approved (official) |
| Vercel MCP | Deployments, logs, domains | — | Pre-approved (official) |
| GitHub MCP | Repository, PRs, issues, code | — | Pre-approved (official) |
| Google Drive MCP | File storage, documents | — | Pre-approved (official) |

### Claude Code Skills
| Skill | Purpose | Last Audited | Alfred Approval |
|-------|---------|--------------|-----------------|
| `claude-api` | Anthropic SDK integrations | — | Pre-approved (official) |
| `code-review` | Automated code review | — | Pre-approved (official) |
| `security-review` | Security audit | — | Pre-approved (official) |
| `verify` | Browser-test features | — | Pre-approved (official) |
| `run` | Start app and confirm behavior | — | Pre-approved (official) |
| `review` | PR review | — | Pre-approved (official) |
| `init` | Initialize project documentation | — | Pre-approved (official) |

### npm Packages (Supabase → Neon migration)
All approved by Alfred under the user-approved stack decision of 2026-12-02 (Neon Postgres + Drizzle + Better Auth + Cloudflare R2).

| Package | Purpose | Added | Alfred Approval |
|---------|---------|-------|-----------------|
| `drizzle-orm` | Typed SQL query builder for Neon Postgres (server-only DAL) | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `drizzle-kit` (dev) | Schema introspection (`pull`) and migrations against `DATABASE_URL_MIGRATE` | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `@neondatabase/serverless` | Neon WebSocket `Pool` driver (interactive transactions for the per-request role/user wrapper) | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `better-auth` | Sessions, email/password, magic link, password reset (replaces Supabase Auth) | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `bcryptjs` | Verify legacy Supabase bcrypt password hashes only (rehashed to scrypt on sign-in) | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `@aws-sdk/client-s3` | Cloudflare R2 (S3 API) object storage for photos and DB backups | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `@aws-sdk/s3-request-presigner` | Short-lived presigned R2 GET/PUT URLs | 2026-12-02 | Approved (stack decision 2026-12-02) |
| `pg` + `@types/pg` (dev) | Node Postgres client for ops scripts (count comparison, storage copy) | 2026-12-02 | Approved (stack decision 2026-12-02) |

## Pending Review
_None._

## Rejected Tools
_None yet._

## Approval Criteria
- [ ] GitHub stars: 500+ (1000+ preferred)
- [ ] Last commit: within 60 days
- [ ] License: MIT / Apache 2.0 / BSD
- [ ] No known unpatched CVEs
- [ ] No suspicious postinstall scripts
- [ ] Genuine need not covered by existing tools
- [ ] Full Aria research report completed
- [ ] Alfred has reviewed and signed off
