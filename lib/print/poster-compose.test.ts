import { describe, expect, test } from "vitest";
import { PAPER_IDS, absolutePositions } from "./poster-layout";
import { PRINT_NAME_UNITS, composeOn, composePoster, familyGroups, familyOfPerson, planFolds, readability, selectFamilies, type Composition } from "./poster-compose";
import { fixtureFamily } from "./poster-fixture";
import type { PersonInput, RelationshipInput } from "@/lib/graph/transform";

const big = fixtureFamily(300);

function small(): { people: PersonInput[]; relationships: RelationshipInput[] } {
  return fixtureFamily(12);
}

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01 && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01;

/** Full cards (not copies, not "see family" cards) by person id, across the whole sheet. */
function fullCards(c: Composition) {
  const count = new Map<string, number>();
  for (const p of c.blocks) {
    for (const n of p.block.nodes) {
      if (n.type !== "person" || n.data.refOf || p.block.stubs.has(n.id)) continue;
      count.set(n.id, (count.get(n.id) ?? 0) + 1);
    }
  }
  return count;
}

describe("composePoster on a big family", () => {
  const plans = planFolds(big.people, big.relationships, "en");

  test("the fixture is the size of a real family", () => {
    expect(big.people.length).toBeGreaterThanOrEqual(280);
  });

  test.each(PAPER_IDS)("everyone has exactly one full card on %s", (paper) => {
    const c = composeOn(plans, paper)!;
    const cards = fullCards(c);
    for (const p of big.people) expect(cards.get(p.id), p.id).toBe(1);
  });

  test.each(PAPER_IDS)("panels never overlap and stay inside the frame on %s", (paper) => {
    const c = composeOn(plans, paper)!;
    const boxes = c.blocks.map((b) => ({ x: b.x, y: b.y, width: b.width, height: b.height }));
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      expect(b.x).toBeGreaterThanOrEqual(c.frame.x - 0.01);
      expect(b.y).toBeGreaterThanOrEqual(c.title.y + c.title.height - 0.01);
      expect(b.x + b.width).toBeLessThanOrEqual(c.frame.x + c.frame.width + 0.01);
      expect(b.y + b.height).toBeLessThanOrEqual(c.footer.y + 0.01);
      for (let j = i + 1; j < boxes.length; j++) expect(overlaps(b, boxes[j])).toBe(false);
    }
  });

  test("every card lands inside its own panel", () => {
    const c = composeOn(plans, "A1")!;
    for (const p of c.blocks) {
      for (const [, r] of absolutePositions(p.block.nodes)) {
        const x = p.left + r.x * p.scale;
        const y = p.top + r.y * p.scale;
        expect(x).toBeGreaterThanOrEqual(p.x - 0.5);
        expect(y).toBeGreaterThanOrEqual(p.y - 0.5);
        expect(x + 160 * p.scale).toBeLessThanOrEqual(p.x + p.width + 0.5);
        expect(y + 128 * p.scale).toBeLessThanOrEqual(p.y + p.height + 0.5);
      }
    }
  });

  test("each numbered family has exactly one card pointing to it", () => {
    const c = composeOn(plans, "A0")!;
    const numbers = c.blocks.flatMap((b) => (b.number == null ? [] : [b.number]));
    const pointers = c.blocks.flatMap((b) => [...b.seeFamily.values()]);
    const continued = c.blocks.filter((b) => b.block.kind === "panel" && pointers.includes(b.number!)).map((b) => b.number);
    expect(new Set(pointers).size).toBe(pointers.length);
    for (const n of pointers) expect(numbers).toContain(n);
    expect(continued.length).toBe(pointers.length);
  });

  test("folding prints names several times larger than one long tree", () => {
    const unfolded = composeOn(plans.filter((p) => p.rule === null), "A0")!;
    const folded = composeOn(plans, "A0")!;
    expect(folded.folds).toBeGreaterThan(0);
    expect(folded.namePt).toBeGreaterThan(unfolded.namePt * 2);
    expect(folded.namePt).toBeCloseTo(folded.scale * PRINT_NAME_UNITS, 5);
  });

  test("bigger paper never prints smaller names", () => {
    const sizes = (["A3", "A2", "A1", "A0"] as const).map((p) => composeOn(plans, p)!.namePt);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeGreaterThan(sizes[i - 1]);
  });
});

describe("orientation", () => {
  test.each(PAPER_IDS)("every %s poster is landscape", (paper) => {
    const c = composePoster(big.people, big.relationships, paper, "en")!;
    expect(c.orientation).toBe("landscape");
    expect(c.pageWidth).toBeGreaterThan(c.pageHeight);
  });
});

describe("reading direction", () => {
  test("in Arabic, panels are numbered from the right", () => {
    const c = composePoster(big.people, big.relationships, "A1", "ar")!;
    const row = c.blocks.filter((b) => b.number != null && Math.abs(b.y - c.blocks.find((x) => x.number === 1)!.y) < 0.5);
    expect(row.length).toBeGreaterThan(1);
    const one = row.find((b) => b.number === 1)!;
    const two = row.find((b) => b.number === 2)!;
    expect(one.x).toBeGreaterThan(two.x);
  });
});

describe("composePoster on a small family", () => {
  test("isn't folded: one connected tree", () => {
    const { people, relationships } = small();
    const c = composePoster(people, relationships, "A3", "en")!;
    expect(c.folds).toBe(0);
    expect(c.blocks).toHaveLength(1);
    expect(["wall", "close"]).toContain(readability(c.namePt));
  });

  test("an empty tree has nothing to print", () => {
    expect(composePoster([], [], "A3", "en")).toBeNull();
  });
});

describe("choosing families", () => {
  const groups = familyGroups(big.people, big.relationships, "en");

  test("lists families oldest first, each named after its couple", () => {
    expect(groups.length).toBeGreaterThan(10);
    expect(groups[0].generation).toBe(0);
    expect(groups[0].size).toBe(big.people.length);
    expect(groups[0].heads.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < groups.length; i++) expect(groups[i].generation).toBeGreaterThanOrEqual(groups[i - 1].generation);
  });

  test("one family: its people, their partners, and no one else", () => {
    const g = groups.find((x) => x.generation === 1)!;
    const picked = selectFamilies(big.people, big.relationships, [g.id]);
    expect(picked.people.length).toBe(g.size);
    const ids = new Set(picked.people.map((p) => p.id));
    for (const p of picked.people) {
      if (p.father_id) expect(ids.has(p.father_id)).toBe(true);
      if (p.mother_id) expect(ids.has(p.mother_id)).toBe(true);
    }
    for (const r of picked.relationships) expect(ids.has(r.person_a_id) && ids.has(r.person_b_id)).toBe(true);
    const c = composePoster(picked.people, picked.relationships, "A3", "en")!;
    expect(fullCards(c).size).toBe(g.size);
  });

  test("a family inside another chosen family isn't counted twice", () => {
    const parent = groups.find((x) => x.generation === 1)!;
    const inside = groups.find((x) => x.ancestors[0] === parent.id)!;
    const both = selectFamilies(big.people, big.relationships, [parent.id, inside.id]);
    expect(both.people.length).toBe(parent.size);
  });

  test("my family and my grandparents' family", () => {
    const grandchild = big.people.find((p) => {
      const father = big.people.find((x) => x.id === p.father_id);
      return father?.father_id;
    })!;
    const { parents, grandparents } = familyOfPerson(big.people, big.relationships, grandchild.id);
    expect(parents).toBeTruthy();
    expect(grandparents).toBeTruthy();
    expect(groups.find((g) => g.id === grandparents)!.size).toBeGreaterThan(groups.find((g) => g.id === parents)!.size);
  });
});

describe("readability", () => {
  test("in words", () => {
    expect(readability(12)).toBe("wall");
    expect(readability(8)).toBe("close");
    expect(readability(5.5)).toBe("small");
    expect(readability(3)).toBe("unreadable");
  });
});
