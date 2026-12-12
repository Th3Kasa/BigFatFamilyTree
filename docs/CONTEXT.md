# docs: contract for the documentation shelves

One job: keep the product's planning records, feature notes, runbooks and design spec findable.

## Inputs
- None generated. All material is human-authored markdown.
- Reference (stable): `_shared/design-spec.md`, the app's design spec.

## Shelves
| Folder | Holds | Notes |
|---|---|---|
| `plans/` | Record library: one file per milestone, plus `redesign.md` | Each file starts with a dated status line |
| `features/` | Product notes (`pin-login.md`, `profile-timeline.md`) | Human-edited |
| `ops/` | Runbooks (`supabase-auth-setup.md`) | Human-edited |
| `_shared/` | Factory: the design spec | Changes rarely |
| `project-summary.md` | Catalog of the project | Human-edited |

`features/`, `ops/` and `_shared/` hold one or two files each, below the point where a contract adds value, so they have no CONTEXT.md of their own. This file covers them.

## Process
- A new plan is a copy of the most recent milestone file in `plans/`. Its first line is a status line: `status: planned | active | done`.
- A feature note or runbook is edited in place.

## Outputs
- None generated. Outputs are the markdown files themselves.

## Check
- A person reads each plan's status line and confirms it matches the merged PRs. No script yet.

## Known historical text
- The milestone plans and `_archive/dogfood-output/code-review.md` cite paths from before the `src/` move (`app/`, `lib/`, `docs/superpowers/`). They are dated records. Do not rewrite them.
