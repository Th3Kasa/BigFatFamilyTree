import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DESKTOP_QUERY } from "@/lib/client/use-media-query";

let transform: [number, number, number] = [0, 0, 1];
vi.mock("@xyflow/react", () => ({
  useStore: (sel: (s: { transform: [number, number, number]; height: number }) => unknown) => sel({ transform, height: 2000 }),
}));

const { GenerationRail } = await import("./GenerationRail");

// Phone or computer, as far as the rail's default is concerned.
let desktop = true;
const realMatchMedia = window.matchMedia;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  desktop = true;
  window.matchMedia = ((query: string) => ({
    media: query,
    matches: query === DESKTOP_QUERY ? desktop : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.matchMedia = realMatchMedia;
});

const rows = [
  { index: 0, count: 4, collapsed: false, centerY: 64 },
  { index: 1, count: 14, collapsed: true, centerY: 276 },
  { index: 2, count: 22, collapsed: false, centerY: 400 },
];

const chips = () => [...host.querySelectorAll<HTMLButtonElement>("button[data-generation]")];
const railButton = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => !b.hasAttribute("data-generation"))!;

/** A fresh mount, as after a reload. */
function remount(lang: "en" | "ar" = "en") {
  act(() => root.unmount());
  root = createRoot(host);
  act(() => root.render(<GenerationRail rows={rows} lang={lang} onToggle={() => {}} />));
}

describe("GenerationRail", () => {
  test("a button per generation; minimised ones say how many are hidden; clicking toggles", () => {
    transform = [0, 100, 1];
    const onToggle = vi.fn();
    act(() => root.render(<GenerationRail rows={rows} lang="en" onToggle={onToggle} />));
    expect(chips().map((b) => b.getAttribute("aria-label"))).toEqual([
      "Minimise generation 1 (4 people)",
      "Show generation 2 (14 people)",
      "Minimise generation 3 (22 people)",
    ]);
    expect(chips()[1].getAttribute("aria-expanded")).toBe("false");
    expect(chips()[1].textContent).toContain("14 hidden");
    act(() => chips()[1].click());
    expect(onToggle).toHaveBeenCalledWith(1);
  });

  test("zoomed out, the buttons stack in a list instead of following the rows", () => {
    transform = [0, 0, 0.1];
    act(() => root.render(<GenerationRail rows={rows} lang="ar" onToggle={() => {}} />));
    const nav = host.querySelector("nav")!;
    expect(nav.getAttribute("aria-label")).toBe("الأجيال");
    expect(chips()).toHaveLength(3);
    expect(chips()[0].style.position).toBe("");
  });
});

describe("Folding the whole rail away", () => {
  test("on a computer it starts open; its button folds it to one 44px 'Generations' button, remembered after a reload", () => {
    transform = [0, 0, 0.1];
    act(() => root.render(<GenerationRail rows={rows} lang="en" onToggle={() => {}} />));
    const button = railButton();
    expect(button.textContent).toBe("Generations");
    expect(button.className).toContain("h-11");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-controls")!)).not.toBeNull();

    act(() => button.click());
    expect(chips()).toHaveLength(0);
    expect(railButton().getAttribute("aria-expanded")).toBe("false");
    expect(localStorage.getItem("bft.tree.railHidden")).toBe("1");

    remount();
    expect(chips()).toHaveLength(0);
    expect(railButton().getAttribute("aria-expanded")).toBe("false");
  });

  test("on a phone it starts folded; opening it is remembered too", () => {
    desktop = false;
    transform = [0, 0, 0.1];
    act(() => root.render(<GenerationRail rows={rows} lang="ar" onToggle={() => {}} />));
    expect(chips()).toHaveLength(0);
    expect(railButton().textContent).toBe("الأجيال");
    expect(railButton().getAttribute("aria-expanded")).toBe("false");

    act(() => railButton().click());
    expect(chips()).toHaveLength(3);
    expect(localStorage.getItem("bft.tree.railHidden")).toBe("0");

    remount("ar");
    expect(chips()).toHaveLength(3);
  });
});
