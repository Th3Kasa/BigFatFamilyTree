"use client";

import { useEffect, useRef } from "react";

/** A tab coming back fires both "focus" and "visibilitychange": within this window they count as one. */
export const WAKE_DEBOUNCE_MS = 1_000;

/**
 * Runs `callback` every `intervalMs` while the tab is visible, and once more
 * as soon as the member comes back to it (tab shown again or window focused).
 * Hidden tabs go quiet. The latest `callback` is always used, so it may read
 * fresh state without restarting the timer. Pass `enabled = false` to stop.
 */
export function useVisiblePoll(callback: () => void, intervalMs: number, enabled = true): void {
  const latest = useRef(callback);
  useEffect(() => {
    latest.current = callback;
  });

  useEffect(() => {
    if (!enabled) return;
    let lastWake = Number.NEGATIVE_INFINITY;
    const isVisible = () => document.visibilityState === "visible";

    const timer = window.setInterval(() => {
      if (isVisible()) latest.current();
    }, intervalMs);

    const onWake = () => {
      if (!isVisible()) return;
      const now = Date.now();
      if (now - lastWake < WAKE_DEBOUNCE_MS) return;
      lastWake = now;
      latest.current();
    };

    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
    };
  }, [enabled, intervalMs]);
}
