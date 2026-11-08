import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { PersonInput } from "@/lib/graph/transform";
import type { TreeExportData } from "@/lib/actions/tree-export";

vi.mock("@/lib/actions/tree-export", () => ({ loadTreeForExport: vi.fn(async () => ({ ok: true, people: [], relationships: [] })) }));

const { CurrentPersonProvider } = await import("@/components/providers/current-person-provider");
const { ExportTreeButton } = await import("./ExportTreeButton");
const { TreeExportDialog } = await import("./TreeExportDialog");

const me = { id: "p1", slug: null, given_en: "Rami", given_ar: null, family_name_en: null, family_name_ar: null, photo_url: null };
const person = (id: string): PersonInput => ({
  id, slug: id, given_en: id, given_ar: null, family_name_en: null, family_name_ar: null, father_id: null, mother_id: null, gender: "m", is_placeholder: false, photo_url: null, pos_x: null, pos_y: null,
});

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

/** The dialog renders in a portal, so look across the whole document. */
const page = () => document.body.textContent ?? "";
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim() === name);

async function openDialog(lang: "ar" | "en", load: () => Promise<TreeExportData>) {
  await act(async () => {
    root.render(<TreeExportDialog lang={lang} onClose={() => {}} load={load} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("ExportTreeButton", () => {
  test("a linked member sees it", () => {
    act(() =>
      root.render(
        <CurrentPersonProvider person={me}>
          <ExportTreeButton lang="en" />
        </CurrentPersonProvider>,
      ),
    );
    expect(buttonNamed("Download PDF of the family tree")).toBeTruthy();
  });

  test("an account not linked to the tree doesn't", () => {
    act(() =>
      root.render(
        <CurrentPersonProvider person={null}>
          <ExportTreeButton lang="en" />
        </CurrentPersonProvider>,
      ),
    );
    expect(document.querySelector("button")).toBeNull();
  });
});

describe("TreeExportDialog", () => {
  test("asks for a name size and a paper, says how many pages that makes, and updates as you choose", async () => {
    await openDialog("en", async () => ({ ok: true, people: [person("a"), person("b")], relationships: [] }));
    const byName = (name: string) => radios().filter((r) => r.name === name);
    expect(byName("name-size").map((r) => r.value)).toEqual(["large", "medium", "small"]);
    expect(byName("paper").map((r) => r.value)).toEqual(["A4", "A3", "A2", "A1", "A0"]);
    expect(byName("name-size").find((r) => r.checked)?.value).toBe("medium");
    expect(byName("paper").find((r) => r.checked)?.value).toBe("A3");
    // Two people fit on one sheet: no map page, a single-page download.
    expect(page()).toContain("Fits on one A3 page.");
    expect(buttonNamed("Download A3 PDF")).toBeTruthy();

    await act(async () => byName("paper")[0].click());
    expect(page()).toContain("Fits on one A4 page.");
    expect(buttonNamed("Download A4 PDF")).toBeTruthy();
  });

  test("a wide family spreads over several pages plus a map page", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...person(`k${i}`), father_id: "dad" }));
    await openDialog("en", async () => ({ ok: true, people: [person("dad"), ...many], relationships: [] }));
    expect(page()).toMatch(/\d+ pages of A3 \(\d+ across, \d+ down\), plus a first page showing how to join them/);
    expect(buttonNamed("Download A3 PDF")).toBeUndefined();
    expect([...document.querySelectorAll("button")].some((b) => /^Download \d+-page PDF$/.test(b.textContent?.trim() ?? ""))).toBe(true);
  });
  test("an unlinked account is told how to get access, with no retry", async () => {
    await openDialog("en", async () => ({ ok: false, reason: "not-linked" }));
    expect(page()).toContain("Ask an admin to link your account");
    expect(buttonNamed("Try again")).toBeUndefined();
  });

  test("a failed load can be retried", async () => {
    const load = vi.fn<() => Promise<TreeExportData>>();
    load.mockResolvedValueOnce({ ok: false, reason: "failed" });
    load.mockResolvedValueOnce({ ok: true, people: [person("a")], relationships: [] });
    await openDialog("en", load);
    const retry = buttonNamed("Try again");
    expect(retry).toBeTruthy();
    await act(async () => retry!.click());
    await act(async () => {
      await Promise.resolve();
    });
    expect(radios()).toHaveLength(8);
  });

  test("an empty tree says so instead of offering a blank poster", async () => {
    await openDialog("en", async () => ({ ok: true, people: [], relationships: [] }));
    expect(page()).toContain("no one on the tree yet");
    expect(radios()).toHaveLength(0);
  });

  test("speaks Arabic", async () => {
    await openDialog("ar", async () => ({ ok: true, people: [person("a")], relationships: [] }));
    expect(page()).toContain("الورق الذي ستطبع عليه");
  });
});
