import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersonInput } from "@/lib/graph/transform";

/** Props the finder handed to the embedded tree on the last render. */
let canvasProps: Record<string, unknown> | null = null;
vi.mock("next/dynamic", () => ({
  default: () =>
    function CanvasStub(props: Record<string, unknown>) {
      canvasProps = props;
      return <div data-testid="canvas" />;
    },
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { RelationshipFinder } = await import("./RelationshipFinder");

function person(id: string, given_en: string, o: Partial<PersonInput> = {}): PersonInput {
  return {
    id,
    slug: id,
    given_en,
    given_ar: null,
    family_name_en: "Haddad",
    family_name_ar: null,
    father_id: null,
    mother_id: null,
    gender: "m",
    is_placeholder: false,
    photo_url: null,
    pos_x: null,
    pos_y: null,
    ...o,
  };
}

const people = [person("dad", "Youssef"), person("kid", "Khaled", { father_id: "dad" })];

let root: Root;
let host: HTMLDivElement;
/** A finger, not a mouse. */
let touch = false;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  canvasProps = null;
  window.matchMedia = ((q: string) => ({
    matches: q.includes("pointer: fine") ? !touch : false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render() {
  act(() => {
    root.render(
      <RelationshipFinder people={people} relationships={[]} nodes={[]} edges={[]} lang="en" initialA="kid" initialB="dad" />,
    );
  });
}

describe("RelationshipFinder 'On the tree' map", () => {
  test("on a touch screen it is a still preview that can open full screen", () => {
    touch = true;
    render();
    expect(canvasProps).toMatchObject({ touchPreview: true, allowFullScreen: true, readOnly: true });
    // `.tree-stage` is what full screen spreads over the whole viewport.
    expect(host.querySelector('[data-testid="canvas"]')?.parentElement?.classList.contains("tree-stage")).toBe(true);
  });

  test("with a mouse it stays an ordinary pannable map", () => {
    touch = false;
    render();
    expect(canvasProps).toMatchObject({ touchPreview: false, allowFullScreen: false });
    expect(host.querySelector('[data-testid="canvas"]')?.parentElement?.classList.contains("tree-stage")).toBe(false);
  });
});
