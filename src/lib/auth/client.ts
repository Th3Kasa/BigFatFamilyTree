import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";

// Browser side of Better Auth. Same origin (/api/auth), so no base URL and no
// CORS. Only the email flows use it: password sign-in, magic links and password
// resets. PIN forms keep calling their server actions (src/lib/actions/pin.ts).
export const authClient = createAuthClient({ plugins: [magicLinkClient()] });

/** What a failed Better Auth call returns (fields are optional on purpose). */
export type AuthClientError = { code?: string; message?: string; status?: number; statusText?: string };

/** The upgrade notice on the sign-in page stays dismissed for a year once closed. */
export const UPGRADE_NOTICE_COOKIE = "bfft_upgraded";
export const UPGRADE_NOTICE_MAX_AGE = 60 * 60 * 24 * 365;

/** The Set-Cookie string for dismissing the notice (non-sensitive, so readable by script). */
export function upgradeNoticeCookie(secure: boolean): string {
  return `${UPGRADE_NOTICE_COOKIE}=1; Max-Age=${UPGRADE_NOTICE_MAX_AGE}; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
}
