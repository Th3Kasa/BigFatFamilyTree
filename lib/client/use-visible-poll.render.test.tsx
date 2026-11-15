import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useVisiblePoll, WAKE_DEBOUNCE_MS } from "./use-visible-poll";

const EVERY = 15_000;

let visibility: DocumentVisibilityState = "visible";
let host: HTMLDivElement;
let root: Root;

function Poller({ cb, enabled = true }: { cb: () => void; enabled?: boolean }) {
  useVisiblePoll(cb, EVERY, enabled);
  return null;
}

function render(node: React.ReactNode) {
  act(() => root.render(node));
}

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useVisiblePoll", () => {
  test("ticks on the interval only while the tab is visible", () => {
    const cb = vi.fn();
    render(<Poller cb={cb} />);
    expect(cb).not.toHaveBeenCalled(); // nothing on mount: the page was just rendered

    act(() => vi.advanceTimersByTime(EVERY));
    expect(cb).toHaveBeenCalledTimes(1);

    visibility = "hidden"; // hidden without an event: the next ticks are skipped
    act(() => vi.advanceTimersByTime(EVERY * 3));
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("fires at once when the tab becomes visible, and focus right after doesn't double it", () => {
    const cb = vi.fn();
    render(<Poller cb={cb} />);

    setVisibility("hidden");
    expect(cb).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(cb).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(cb).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(WAKE_DEBOUNCE_MS));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(cb).toHaveBeenCalledTimes(2);
  });

  test("always calls the latest callback without restarting the timer", () => {
    const first = vi.fn();
    const second = vi.fn();
    render(<Poller cb={first} />);
    act(() => vi.advanceTimersByTime(EVERY / 2));
    render(<Poller cb={second} />);
    act(() => vi.advanceTimersByTime(EVERY / 2));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  test("stops when disabled or unmounted, and leaves no timers or listeners behind", () => {
    const cb = vi.fn();
    render(<Poller cb={cb} enabled={false} />);
    act(() => vi.advanceTimersByTime(EVERY * 2));
    setVisibility("visible");
    expect(cb).not.toHaveBeenCalled();

    render(<Poller cb={cb} />);
    act(() => root.unmount());
    root = createRoot(host); // afterEach unmounts again
    act(() => vi.advanceTimersByTime(EVERY * 2));
    setVisibility("visible");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(cb).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("runs one timer under StrictMode's double effects", () => {
    const cb = vi.fn();
    render(
      <StrictMode>
        <Poller cb={cb} />
      </StrictMode>,
    );
    act(() => vi.advanceTimersByTime(EVERY));
    expect(cb).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
