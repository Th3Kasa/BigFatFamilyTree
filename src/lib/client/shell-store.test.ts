import { describe, it, expect, vi } from "vitest";
import { shell } from "./shell-store";

describe("shell focus requests", () => {
  it("reports false when no canvas is listening", () => {
    expect(shell.requestFocus("p1")).toBe(false);
  });

  it("delivers the id to a mounted canvas and stops after unsubscribe", () => {
    const listener = vi.fn();
    const off = shell.onFocusRequest(listener);
    expect(shell.requestFocus("p2")).toBe(true);
    expect(listener).toHaveBeenCalledWith("p2");
    off();
    expect(shell.requestFocus("p3")).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("shell full-screen flag", () => {
  it("mirrors the flag on <html data-immersive> and clears it again", () => {
    expect(shell.isImmersive()).toBe(false);
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(false);
    shell.setImmersive(true);
    expect(shell.isImmersive()).toBe(true);
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(true);
    shell.setImmersive(false);
    expect(shell.isImmersive()).toBe(false);
    expect(document.documentElement.hasAttribute("data-immersive")).toBe(false);
  });

  it("only tells subscribers when the value really changes", async () => {
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { createElement } = await import("react");
    const { useShell } = await import("./shell-store");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const renders = vi.fn();
    function Probe() {
      const on = useShell((s) => s.immersive);
      renders(on);
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    act(() => root.render(createElement(Probe)));
    act(() => shell.setImmersive(true));
    act(() => shell.setImmersive(true));
    act(() => shell.setImmersive(false));
    expect(renders.mock.calls.map((c) => c[0])).toEqual([false, true, false]);
    act(() => root.unmount());
  });
});

describe("shell context person", () => {
  it("prefers the open profile over the canvas selection", () => {
    shell.setCanvasPerson({ id: "c", slug: null, name: "Canvas" });
    expect(shell.contextPerson()?.id).toBe("c");
    shell.setPagePerson({ id: "p", slug: "p-slug", name: "Page" });
    expect(shell.contextPerson()?.id).toBe("p");
    shell.setPagePerson(null);
    shell.setCanvasPerson(null);
    expect(shell.contextPerson()).toBeNull();
  });
});
