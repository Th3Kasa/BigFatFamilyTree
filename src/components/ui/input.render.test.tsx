import { describe, expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Input } from "./input";
import { fieldClass } from "@/components/members/primitives";

/** Below 16px, iPhone Safari zooms the whole page in when a field gets focus. */
describe("shared text fields on phones", () => {
  test("Input is 16px text and 44px tall below 768px, 15px from tablet up", () => {
    const html = renderToStaticMarkup(<Input aria-label="Name" />);
    const cls = /class="([^"]+)"/.exec(html)![1].split(" ");
    expect(cls).toContain("text-base");
    expect(cls).toContain("md:text-[15px]");
    expect(cls).toContain("h-11");
    expect(cls).not.toContain("text-[15px]");
    expect(cls).not.toContain("text-sm");
  });

  test("the members fieldClass is 16px text and at least 44px tall", () => {
    const cls = fieldClass.split(" ");
    expect(cls).toContain("text-base");
    expect(cls).toContain("min-h-[52px]");
  });
});
