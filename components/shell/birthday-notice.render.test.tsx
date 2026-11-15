import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const person = (id: string, given_en: string, birth_date: string | null, death_date: string | null = null) => ({
  id,
  slug: id,
  given_en,
  given_ar: null,
  family_name_en: "Morkos",
  family_name_ar: null,
  photo_url: null,
  gender: null,
  birth_date,
  death_date,
});

let people: ReturnType<typeof person>[] = [];
vi.mock("@/lib/client/family-directory", () => ({
  useFamilyDirectory: () => ({ people, stories: [] }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { BirthdayNotice } = await import("./BirthdayNotice");

let root: Root;
let host: HTMLDivElement;
/** Narrower than 768px. */
let phone = false;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  phone = false;
  window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") || (q.includes("min-width") && !phone), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 8, 9, 0));
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const text = () => host.textContent ?? "";
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label)!;

describe("BirthdayNotice", () => {
  test("lists this week's and this month's birthdays, but not people who have died", () => {
    people = [
      person("basem", "Basem", "1998-10-08"),
      person("hanan", "Hanan", "1964-10-20"),
      person("late", "Adly", "1954-10-09", "2000-03-11"),
      person("nodate", "Amir", null),
    ];
    act(() => root.render(<BirthdayNotice lang="en" />));
    expect(text()).toContain("Family birthdays");
    expect(text()).toContain("This week");
    expect(text()).toContain("Basem Morkos");
    expect(text()).not.toContain("turns");
    expect(text()).toContain("Today");
    expect(text()).toContain("Later this month");
    expect(text()).toContain("Hanan Morkos");
    expect(text()).not.toContain("Adly");
    expect(host.querySelector('a[href="/person/basem"]')).not.toBeNull();
  });

  test("minimises to a pill, remembered on this device after a reload, and opens again from it", () => {
    people = [person("basem", "Basem", "1998-10-08")];
    act(() => root.render(<BirthdayNotice lang="en" />));
    act(() => button("Minimise birthdays").click());
    expect(text()).not.toContain("Family birthdays");
    expect(text()).toContain("1 birthday this week");
    expect(localStorage.getItem("bft.birthdays.minimised")).toBe("1:basem");

    // A reload (fresh mount) keeps it minimised.
    act(() => root.unmount());
    root = createRoot(host);
    act(() => root.render(<BirthdayNotice lang="en" />));
    expect(text()).not.toContain("Family birthdays");

    act(() => button("1 birthday this week").click());
    expect(text()).toContain("Family birthdays");
    expect(localStorage.getItem("bft.birthdays.minimised")).toBe("0:basem");
  });

  test("new birthdays coming up bring the note back", () => {
    people = [person("basem", "Basem", "1998-10-08")];
    localStorage.setItem("bft.birthdays.minimised", "1:someone-else");
    act(() => root.render(<BirthdayNotice lang="en" />));
    expect(text()).toContain("Family birthdays");
  });

  test("on a phone it starts as a small cake button with the count, sized for a finger, hidden in full screen", () => {
    phone = true;
    people = [person("basem", "Basem", "1998-10-08"), person("hanan", "Hanan", "1964-10-09")];
    act(() => root.render(<BirthdayNotice lang="en" />));
    expect(text()).not.toContain("Family birthdays");
    const pill = host.querySelector("button")!;
    expect(pill.className).toContain("min-h-11");
    expect(pill.className).toContain("min-w-11");
    expect(pill.querySelector("span.md\\:hidden")?.textContent).toBe("2");
    // The full wording is still read out.
    expect(pill.getAttribute("aria-label")).toBe("2 birthdays this week");
    expect(host.querySelector("[data-immersive-hide]")).not.toBeNull();
    act(() => pill.click());
    expect(text()).toContain("Family birthdays");
  });

  test("shows nothing when no birthdays are coming up", () => {
    people = [person("amir", "Amir", "1990-03-01")];
    act(() => root.render(<BirthdayNotice lang="en" />));
    expect(host.innerHTML).toBe("");
  });
});
