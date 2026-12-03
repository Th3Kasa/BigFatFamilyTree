import "server-only";
import { env } from "@/lib/env";

/**
 * The OAuth redirect_uri for connecting Google Drive. Built from the configured
 * site address (BETTER_AUTH_URL), never from the request's URL or Host header,
 * so a forged Host can't steer Google's code elsewhere. The connect and callback
 * routes must send Google the identical value, so both use this.
 */
export function driveCallbackUrl(): string {
  return new URL("/api/drive/callback", env().BETTER_AUTH_URL).toString();
}
