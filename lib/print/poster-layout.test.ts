import { describe, expect, test } from "vitest";
import {
  HEADER_UNITS,
  NAME_SIZES,
  NAME_UNITS,
  PAGE_MARGIN,
  PAGE_OVERLAP,
  PAPER_IDS,
  PAPERS,
  TITLE_UNITS,
  absolutePositions,
  isVisible,
  mapView,
  planTiles,
  posterBounds,
  tileView,
  type Bounds,
} from "./poster-layout";
import { NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import type { GraphEdge, GraphNode } from "@/lib/graph/transform";

const node = (id: string, x: number, y: number, parentId?: string) => ({ id, position: { x, y }, parentId }) as unknown as GraphNode;

/** About the size of a 300-person family: very wide, seven rows. */
const bigFamily: Bounds = { minX: 0, minY: -HEADER_UNITS, maxX: 25000, maxY: 1750 };
const smallFamily: Bounds = { minX: 0, minY: -HEADER_UNITS, maxX: 1600, maxY: 600 };

describe("absolutePositions", () => {
  test("reference cards are placed relative to their host", () => {
    const abs = absolutePositions([node("host", 100, 200), node("ref", 240, 0, "host")]);
    expect(abs.get("ref")).toMatchObject({ x: 340, y: 200 });
  });
});

describe("posterBounds", () => {
  test("covers every card, the title above, leaves and low marriage lines", () => {
    const edges = [{ data: { lane: 2 } }] as unknown as GraphEdge[];
    const b = posterBounds([node("a", 0, 0), node("b", 3000, 500)], edges);
    expect(b.minX).toBeLessThan(0);
    expect(b.maxX).toBeGreaterThan(3000 + NODE_WIDTH);
    expect(b.minY).toBeLessThanOrEqual(-HEADER_UNITS);
    expect(b.maxY).toBeGreaterThan(500 + NODE_HEIGHT + 2 * 16);
  });

  test("a tiny family is still wide enough for the title", () => {
    const b = posterBounds([node("a", 0, 0)], []);
    expect(b.maxX - b.minX).toBeGreaterThan(TITLE_UNITS.width);
  });

  test("an empty tree still has a size", () => {
    expect(posterBounds([], []).maxX).toBeGreaterThan(0);
  });
});

describe("planTiles", () => {
  test("names print at exactly the size chosen", () => {
    for (const size of ["large", "medium", "small"] as const) {
      expect(planTiles(bigFamily, "A3", size).scale * NAME_UNITS).toBeCloseTo(NAME_SIZES[size]);
    }
  });

  test("a big family takes several sheets; a small one fits on one with no map page", () => {
    const big = planTiles(bigFamily, "A3", "medium");
    expect(big.tiles).toBeGreaterThan(4);
    expect(big.pages).toBe(big.tiles + 1);
    const small = planTiles(smallFamily, "A3", "small");
    expect(small.tiles).toBe(1);
    expect(small.pages).toBe(1);
  });

  test("bigger names mean more sheets; bigger paper means fewer", () => {
    const sheets = (paper: (typeof PAPER_IDS)[number], size: "large" | "small") => planTiles(bigFamily, paper, size).tiles;
    expect(sheets("A3", "large")).toBeGreaterThan(sheets("A3", "small"));
    for (let i = 1; i < PAPER_IDS.length; i++) expect(sheets(PAPER_IDS[i], "large")).toBeLessThanOrEqual(sheets(PAPER_IDS[i - 1], "large"));
  });

  test("picks whichever way up needs fewer sheets", () => {
    expect(planTiles(bigFamily, "A4", "medium").orientation).toBe("landscape");
    expect(planTiles({ minX: 0, minY: -HEADER_UNITS, maxX: 1000, maxY: 9000 }, "A4", "medium").orientation).toBe("portrait");
  });

  test("the joined sheets are big enough for the whole poster", () => {
    for (const paper of PAPER_IDS) {
      const p = planTiles(bigFamily, paper, "large");
      const joinedW = p.columns * (p.contentWidth - PAGE_OVERLAP) + PAGE_OVERLAP;
      const joinedH = p.rows * (p.contentHeight - PAGE_OVERLAP) + PAGE_OVERLAP;
      expect(joinedW).toBeGreaterThanOrEqual((bigFamily.maxX - bigFamily.minX) * p.scale - 0.01);
      expect(joinedH).toBeGreaterThanOrEqual((bigFamily.maxY - bigFamily.minY) * p.scale - 0.01);
    }
  });

  test("reports the finished size in millimetres", () => {
    const p = planTiles(bigFamily, "A3", "medium");
    expect(p.posterMm[0]).toBe(Math.round(((25000 * 8) / NAME_UNITS) * (25.4 / 72)));
  });

  test("A sizes are the real ISO ones", () => {
    expect(PAPERS.A4.mm).toEqual([210, 297]);
    expect(PAPERS.A0.mm).toEqual([841, 1189]);
    expect(PAPERS.A3.long / PAPERS.A3.short).toBeCloseTo(Math.SQRT2, 2);
  });
});

describe("tileView", () => {
  const plan = planTiles(bigFamily, "A3", "medium");

  test("the first sheet starts the poster just inside its margin", () => {
    const v = tileView(plan, 0, 0);
    expect(v.left + bigFamily.minX * v.scale).toBeCloseTo(PAGE_MARGIN + plan.offsetX);
    expect(v.top + bigFamily.minY * v.scale).toBeCloseTo(PAGE_MARGIN + plan.offsetY);
  });

  test("neighbouring sheets repeat exactly the overlap strip", () => {
    const a = tileView(plan, 0, 0).visible!;
    const b = tileView(plan, 1, 0).visible!;
    expect((a.maxX - b.minX) * plan.scale).toBeCloseTo(PAGE_OVERLAP);
  });

  test("together the sheets cover the whole poster", () => {
    const first = tileView(plan, 0, 0).visible!;
    const last = tileView(plan, plan.columns - 1, plan.rows - 1).visible!;
    expect(first.minX).toBeLessThanOrEqual(bigFamily.minX + 0.01);
    expect(first.minY).toBeLessThanOrEqual(bigFamily.minY + 0.01);
    expect(last.maxX).toBeGreaterThanOrEqual(bigFamily.maxX - 0.01);
    expect(last.maxY).toBeGreaterThanOrEqual(bigFamily.maxY - 0.01);
  });

  test("only draws what lands on the sheet", () => {
    const v = tileView(plan, 0, 0);
    expect(isVisible(v, { minX: 0, minY: 0, maxX: 10, maxY: 10 })).toBe(true);
    expect(isVisible(v, { minX: 24000, minY: 0, maxX: 24100, maxY: 10 })).toBe(false);
  });
});

describe("mapView", () => {
  test("fits the whole poster inside the box, centred", () => {
    const box = { x: 30, y: 100, width: 1000, height: 400 };
    const v = mapView(bigFamily, box);
    const left = v.left + bigFamily.minX * v.scale;
    const right = v.left + bigFamily.maxX * v.scale;
    expect(left).toBeGreaterThanOrEqual(box.x - 0.01);
    expect(right).toBeLessThanOrEqual(box.x + box.width + 0.01);
    expect(left - box.x).toBeCloseTo(box.x + box.width - right);
    expect(isVisible(v, { minX: 1e6, minY: 1e6, maxX: 1e6 + 1, maxY: 1e6 + 1 })).toBe(true);
  });
});
