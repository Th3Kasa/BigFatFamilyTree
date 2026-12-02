// Postgres errors as the app used to see them from supabase-js ({ code, hint,
// message }). Drizzle wraps driver errors in DrizzleQueryError with the
// original on `.cause`; this unwraps either form. Pure.

export type PgErrorInfo = {
  /** SQLSTATE, e.g. "23505" unique violation, "42501" insufficient privilege, "P0001" raise. */
  code: string | null;
  /** RAISE ... USING HINT (the SQL guards use it as a machine-readable reason). */
  hint: string | null;
  /** The constraint a violation is about, when Postgres reports one. */
  constraint: string | null;
  message: string;
};

type Fields = { code?: unknown; hint?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };

function fromObject(o: Fields): PgErrorInfo | null {
  if (typeof o.code !== "string" || !/^[0-9A-Z]{5}$/.test(o.code)) return null;
  return {
    code: o.code,
    hint: typeof o.hint === "string" && o.hint ? o.hint : null,
    constraint: typeof o.constraint === "string" && o.constraint ? o.constraint : null,
    message: typeof o.message === "string" ? o.message : "Database error",
  };
}

/** The Postgres error behind `e` (directly or as a cause), or null when it is not one. */
export function pgError(e: unknown): PgErrorInfo | null {
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const info = fromObject(cur as Fields);
    if (info) return info;
    cur = (cur as Fields).cause;
  }
  return null;
}

/** A short message safe to log (never the bound parameters Drizzle puts in its own message). */
export function errorMessage(e: unknown): string {
  const pg = pgError(e);
  if (pg) return `${pg.code}: ${pg.message}`;
  if (e instanceof Error) return e.message.split("\n")[0];
  return String(e);
}

export const isUniqueViolation = (e: unknown) => pgError(e)?.code === "23505";
export const isPermissionDenied = (e: unknown) => pgError(e)?.code === "42501";
