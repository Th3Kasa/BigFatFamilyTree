import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MotionGlobalConfig } from "framer-motion";
import { PersonStepper } from "./PersonStepper";

// happy-dom cancels Web Animations with a rejected promise; the steps need no animation here.
MotionGlobalConfig.skipAnimations = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const action = async () => null;

function render(lang: "en" | "ar") {
  act(() => {
    root.render(<PersonStepper action={action} people={[]} lang={lang} fatherName="Youssef" />);
  });
}

describe("PersonStepper", () => {
  test("is fully in Arabic when the page is", () => {
    render("ar");
    const text = host.textContent ?? "";
    expect(text).toContain("الاسم الأول");
    expect(text).toContain("اسم العائلة");
    expect(text).toContain("التالي");
    expect(text).toContain("إضافة ابن أو ابنة Youssef");
    expect(host.querySelector('button[aria-label="الأسماء"]')).not.toBeNull();
    for (const english of ["Given name", "Family name", "Next", "Adding child of"]) expect(text).not.toContain(english);
  });

  test("labels its fields and sizes them for phones", () => {
    render("en");
    const input = host.querySelector<HTMLInputElement>('input:not([type="hidden"])');
    const label = host.querySelector(`label[for="${input!.id}"]`);
    expect(label?.textContent).toBe("Given name");
    expect(input!.className).toContain("text-base");
    expect(input!.className).toContain("min-h-11");
  });
});
