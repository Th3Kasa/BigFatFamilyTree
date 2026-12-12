import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useImmersive } from "./use-immersive";
import { shell } from "./shell-store";
import { PHONE_LANDSCAPE_QUERY } from "./use-media-query";

// A controllable matchMedia: only the "phone turned sideways" query can match.
let landscape = false;
const mediaListeners = new Set<() => void>();
const realMatchMedia = window.matchMedia;
function rotate(sideways: boolean) {
  landscape = sideways;
  act(() => mediaListeners.forEach((fn) => fn()));
}

let api: ReturnType<typeof useImmersive>;
const keepApi = (a: ReturnType<typeof useImmersive>) => {
  api = a;
};
function Tree({ enabled = true }: { enabled?: boolean }) {
  const immersive = useImmersive(enabled);
  useEffect(() => keepApi(immersive));
  return <p>{immersive.on ? "on" : "off"}</p>;
}

let root: Root;
let host: HTMLDivElement;
let back: ReturnType<typeof vi.spyOn>;
let fsElement: Element | null = null;
const isOn = () => document.documentElement.hasAttribute("data-immersive");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  landscape = false;
  window.matchMedia = ((query: string) => ({
    media: query,
    get matches() {
      return query === PHONE_LANDSCAPE_QUERY && landscape;
    },
    addEventListener: (_: string, fn: () => void) => mediaListeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => mediaListeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
  window.history.replaceState({ __NA: true }, "");
  back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  fsElement = null;
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fsElement });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  back.mockRestore();
  shell.setImmersive(false);
  mediaListeners.clear();
  window.matchMedia = realMatchMedia;
  delete (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen;
  delete (document as { exitFullscreen?: unknown }).exitFullscreen;
});

describe("full-screen tree", () => {
  test("the button hides the chrome and adds a history entry; exiting steps back over it", () => {
    act(() => root.render(<Tree />));
    expect(host.textContent).toBe("off");
    act(() => api.enter());
    expect(host.textContent).toBe("on");
    expect(isOn()).toBe(true);
    expect((window.history.state as Record<string, unknown>).bftImmersive).toBe(true);
    // Next.js's own history state is kept, so its router doesn't reload the page.
    expect((window.history.state as Record<string, unknown>).__NA).toBe(true);
    act(() => api.exit());
    expect(isOn()).toBe(false);
    expect(back).toHaveBeenCalledTimes(1);
  });

  test("exiting still steps back after a router refresh rewrote the history state", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    // Next replaces the entry's state on router.refresh(), dropping our flag.
    window.history.replaceState({ __NA: true }, "");
    act(() => api.exit());
    expect(isOn()).toBe(false);
    expect(back).toHaveBeenCalledTimes(1);
  });

  test("Esc leaves full screen, unless it is closing a dialog first", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(isOn()).toBe(true);
    dialog.remove();
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(isOn()).toBe(false);
  });

  test("the phone's Back button leaves full screen without going back twice", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    // Back pops our entry: the browser is now on the entry before it.
    window.history.replaceState({ __NA: true }, "");
    act(() => window.dispatchEvent(new PopStateEvent("popstate", { state: { __NA: true } })));
    expect(isOn()).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  test("leaving the tree page never leaves the app without its chrome", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    act(() => root.unmount());
    expect(isOn()).toBe(false);
    expect(shell.isImmersive()).toBe(false);
    // Unmounting is a navigation away: don't undo it with history.back().
    expect(back).not.toHaveBeenCalled();
    root = createRoot(host);
  });

  test("asks the browser for real full screen, and a refusal is harmless", async () => {
    const request = vi.fn(() => Promise.reject(new Error("not allowed")));
    (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen = request;
    act(() => root.render(<Tree />));
    await act(async () => api.enter());
    expect(request).toHaveBeenCalledTimes(1);
    expect(isOn()).toBe(true);
  });

  test("when the browser leaves its full screen (its own Esc), the tree does too", async () => {
    (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen = vi.fn(() => {
      fsElement = document.documentElement;
      return Promise.resolve();
    });
    act(() => root.render(<Tree />));
    await act(async () => api.enter());
    fsElement = null;
    act(() => document.dispatchEvent(new Event("fullscreenchange")));
    expect(isOn()).toBe(false);
  });

  test("works without any full-screen API (iPhone Safari)", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    expect(isOn()).toBe(true);
  });

  test("turning a phone sideways enters full screen; turning it back leaves", () => {
    act(() => root.render(<Tree />));
    rotate(true);
    expect(isOn()).toBe(true);
    rotate(false);
    expect(isOn()).toBe(false);
  });

  test("turning back upright keeps full screen the person chose themselves", () => {
    act(() => root.render(<Tree />));
    act(() => api.enter());
    rotate(true);
    rotate(false);
    expect(isOn()).toBe(true);
  });

  test("does nothing where full screen isn't offered", () => {
    act(() => root.render(<Tree enabled={false} />));
    rotate(true);
    act(() => api.enter());
    expect(isOn()).toBe(false);
    expect(host.textContent).toBe("off");
  });
});
