import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AccountUser as User } from "@/lib/auth/account-user";
import type { CurrentPerson } from "@/lib/members/types";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { UserMenu } = await import("./UserMenu");
const { CurrentPersonProvider } = await import("@/components/providers/current-person-provider");

const user = {
  id: "u1",
  email: "member@example.com",
  app_metadata: {},
  user_metadata: {},
} as unknown as User;

const me: CurrentPerson = {
  id: "p1",
  slug: "basem",
  given_en: "Basem",
  given_ar: "باسم",
  family_name_en: "Morkos",
  family_name_ar: null,
  photo_url: null,
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

function openTab(person: CurrentPerson | null, lang: "en" | "ar" = "en") {
  act(() => {
    root.render(
      <CurrentPersonProvider person={person}>
        <UserMenu user={user} role="viewer" lang={lang} variant="tab" />
      </CurrentPersonProvider>,
    );
  });
  const trigger = host.querySelector("button");
  act(() => trigger!.click());
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

describe("UserMenu 'Me' tab on a phone", () => {
  test("opens a bottom sheet with large rows and a 'My profile' link", () => {
    const sheet = openTab(me);
    expect(sheet).not.toBeNull();
    const profile = [...sheet!.querySelectorAll("a")].find((a) => a.textContent === "My profile");
    expect(profile?.getAttribute("href")).toBe("/person/basem");
    // 48px rows for thumbs.
    expect(profile?.className).toContain("min-h-12");
    expect(sheet!.textContent).toContain("Sign out");
  });

  test("says it in Arabic", () => {
    const sheet = openTab(me, "ar");
    expect(sheet!.textContent).toContain("ملفي الشخصي");
    expect(sheet!.getAttribute("dir")).toBe("rtl");
  });

  test("hides 'My profile' until the account is linked to someone on the tree", () => {
    const sheet = openTab(null);
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).not.toContain("My profile");
    expect(sheet!.textContent).toContain("Replay the tour");
  });
});
