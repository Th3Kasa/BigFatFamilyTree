"use client";

import { useCallback, useEffect, useRef } from "react";
import { shell, useShell } from "./shell-store";
import { PHONE_LANDSCAPE_QUERY, useMediaQuery } from "./use-media-query";

/** Marks the history entry pushed on entering, so the phone's Back button leaves full screen. */
const ENTRY = "bftImmersive";

type HistoryState = Record<string, unknown> | null;
const historyState = () => window.history.state as HistoryState;

/**
 * Ask the browser for real full screen where it exists (Android Chrome,
 * desktop). iPhone Safari has no page full-screen API: there the in-app mode
 * still hides our own chrome, but Safari's bars stay. Resolves to whether the
 * browser actually went full screen; never rejects.
 */
function requestBrowserFullscreen(): Promise<boolean> {
  const el = document.documentElement;
  if (typeof el.requestFullscreen !== "function" || document.fullscreenElement) return Promise.resolve(false);
  try {
    return el.requestFullscreen({ navigationUI: "hide" }).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

function exitBrowserFullscreen() {
  if (!document.fullscreenElement || typeof document.exitFullscreen !== "function") return;
  document.exitFullscreen().catch(() => {
    // Already left (e.g. the person pressed Esc first).
  });
}

/**
 * Full-screen ("immersive") tree. Entering hides the top bar, tab bar, side
 * nav and page title (CSS on `<html data-immersive>`), asks the browser for
 * full screen when it can, and pushes a history entry. It can always be left:
 * the exit button, Esc, the phone's Back button, the browser leaving full
 * screen, or leaving the page. On a phone turned sideways it turns on by
 * itself and turns off again when the phone is turned back, unless the person
 * chose full screen themselves.
 */
export function useImmersive(enabled: boolean) {
  const on = useShell((s) => s.immersive);
  const landscape = useMediaQuery(PHONE_LANDSCAPE_QUERY, false);
  /** "auto": entered by turning the phone sideways. */
  const source = useRef<"manual" | "auto" | null>(null);
  /** Address of the pushed history entry, while it may still be on top. */
  const pushedHref = useRef<string | null>(null);
  /** The browser itself is in full screen because we asked. */
  const browserFs = useRef(false);

  const enter = useCallback(
    (how: "manual" | "auto") => {
      if (!enabled || shell.isImmersive()) return;
      source.current = how;
      shell.setImmersive(true);
      window.history.pushState({ ...(historyState() ?? {}), [ENTRY]: true }, "");
      pushedHref.current = window.location.href;
      void requestBrowserFullscreen().then((ok) => {
        if (!ok) return;
        if (shell.isImmersive()) browserFs.current = true;
        else exitBrowserFullscreen(); // Left again before the browser answered.
      });
    },
    [enabled],
  );

  /** `fromHistory`: the entry is already gone (Back was pressed) or must stay (the page is unmounting). */
  const exit = useCallback((fromHistory = false) => {
    if (!shell.isImmersive()) return;
    source.current = null;
    shell.setImmersive(false);
    if (browserFs.current) {
      browserFs.current = false;
      exitBrowserFullscreen();
    }
    const href = pushedHref.current;
    pushedHref.current = null;
    if (fromHistory || href == null) return;
    // Decide by address, not by our history flag: Next rewrites the history
    // state on a router refresh (e.g. after adding a relative), dropping it.
    const state = historyState();
    if (window.location.href === href) {
      // Step back over our entry so the next Back press isn't wasted.
      window.history.back();
    } else if (state?.[ENTRY]) {
      // The address changed meanwhile (e.g. Family view): keep it, just unmark the entry.
      const rest = { ...state };
      delete rest[ENTRY];
      window.history.replaceState(rest, "");
    }
  }, []);

  // Back button, the browser leaving full screen (its own Esc / gesture), and Esc.
  useEffect(() => {
    if (!enabled) return;
    const onPop = () => {
      if (shell.isImmersive() && !historyState()?.[ENTRY]) exit(true);
    };
    const onFsChange = () => {
      if (!document.fullscreenElement && browserFs.current) {
        browserFs.current = false;
        exit();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || !shell.isImmersive()) return;
      // Esc closes an open dialog or sheet first.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      exit();
    };
    window.addEventListener("popstate", onPop);
    document.addEventListener("fullscreenchange", onFsChange);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("popstate", onPop);
      document.removeEventListener("fullscreenchange", onFsChange);
      window.removeEventListener("keydown", onKey);
    };
  }, [enabled, exit]);

  // Phone turned sideways: full screen by itself; turned back: normal again
  // (only if it was the turn that switched it on).
  useEffect(() => {
    if (!enabled) return;
    if (landscape) enter("auto");
    else if (source.current === "auto") exit();
  }, [enabled, landscape, enter, exit]);

  // Leaving the tree page never leaves the app stuck without its chrome.
  useEffect(() => () => exit(true), [exit]);

  return {
    on: enabled && on,
    enter: useCallback(() => enter("manual"), [enter]),
    exit: useCallback(() => exit(), [exit]),
  };
}
