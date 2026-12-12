// "Has an admin let me in yet?": the timings and the reply shape of
// GET /api/me/status, shared by the route and the screens that poll it.
// Polling, not a live connection: a check while the tab is open and visible.

/** /welcome checks this often while an account waits for an admin. */
export const WELCOME_POLL_MS = 15 * 1000;

/** Inside the app, a member not yet linked to their person checks this often. */
export const LINK_WATCH_POLL_MS = 30 * 1000;

/** Everything the status route ever says: about the caller only, two booleans. */
export type MyStatus = { approved: boolean; linked: boolean };

/** A well-formed reply, or null for anything else (old deploy, error page, ...). */
export function parseMyStatus(body: unknown): MyStatus | null {
  if (typeof body !== "object" || body === null) return null;
  const { approved, linked } = body as Record<string, unknown>;
  if (typeof approved !== "boolean" || typeof linked !== "boolean") return null;
  return { approved, linked };
}
