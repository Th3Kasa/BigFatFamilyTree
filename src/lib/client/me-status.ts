"use client";

import { parseMyStatus, type MyStatus } from "@/lib/members/status-poll";

/** The caller's own { approved, linked }, or null when it can't be told right now. */
export async function fetchMyStatus(): Promise<MyStatus | null> {
  try {
    const res = await fetch("/api/me/status", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return null;
    return parseMyStatus(await res.json());
  } catch {
    return null;
  }
}
