// Timestamps as the app has always seen them.
//
// Supabase (PostgREST) returned timestamptz as JSON, e.g.
//   "2026-05-18T10:00:00.123456+00:00"
// The Neon driver (through Drizzle) hands back Postgres' text output instead:
//   "2026-05-18 10:00:00.123456+00"
// Every timestamptz the app reads is normalised to the PostgREST shape here, so
// string comparisons, Date.parse() and anything rendered stay exactly as before,
// with full microsecond precision (no round trip through Date). Pure.

const PG_TIMESTAMPTZ = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)([+-]\d{2})(?::?(\d{2}))?(?::?(\d{2}))?$/;

/** Postgres timestamptz (text, Date or already ISO) → "YYYY-MM-DDTHH:MM:SS[.ffffff]+HH:MM". Null stays null. */
export function toIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const s = String(value);
  const m = PG_TIMESTAMPTZ.exec(s);
  // 'infinity', BC dates and strings that are already ISO (…Z) pass through untouched.
  if (!m) return s;
  const [, day, time, hours, minutes, seconds] = m;
  return `${day}T${time}${hours}:${minutes ?? "00"}${seconds ? `:${seconds}` : ""}`;
}

/** Like toIsoTimestamp() for a value the schema says is never null. */
export function toIsoTimestampNotNull(value: unknown): string {
  return toIsoTimestamp(value) ?? "";
}
