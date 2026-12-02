import type { NextRequest } from "next/server";
import { getAuth } from "@/lib/auth/server";

// Better Auth's endpoints (/api/auth/*): email + password sign-in, sign-in
// links, password reset, session and sign-out. Built per request through
// getAuth() so nothing reads the secrets at build time.

export const dynamic = "force-dynamic";

export function GET(request: NextRequest): Promise<Response> {
  return getAuth().handler(request);
}

export function POST(request: NextRequest): Promise<Response> {
  return getAuth().handler(request);
}
