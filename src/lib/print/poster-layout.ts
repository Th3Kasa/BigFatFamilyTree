/**
 * Paper sizes for the printed family tree, and the small geometry helpers the
 * poster shares with the canvas. Pure (no browser, no PDF library).
 */

import type { Rect } from "@/lib/graph/geometry";
import { NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import type { GraphNode } from "@/lib/graph/transform";

/** ISO A sheets, and the two poster-frame sizes most shops stock. */
export type PaperId = "A4" | "A3" | "A2" | "A1" | "A0" | "F50x70" | "F70x100";

const MM = 72 / 25.4;
const sheet = (wMm: number, hMm: number) => ({ short: wMm * MM, long: hMm * MM, mm: [wMm, hMm] as [number, number] });

/** In PDF points (1 pt = 1/72 inch), short side first, plus millimetres to show people. */
export const PAPERS: Record<PaperId, { short: number; long: number; mm: [number, number] }> = {
  A4: sheet(210, 297),
  A3: sheet(297, 420),
  A2: sheet(420, 594),
  A1: sheet(594, 841),
  A0: sheet(841, 1189),
  F50x70: sheet(500, 700),
  F70x100: sheet(700, 1000),
};

/** Smallest first, so the first one that reads well is the one to recommend. */
export const PAPER_IDS: PaperId[] = ["A4", "A3", "A2", "F50x70", "A1", "F70x100", "A0"];

/** "A2" or "50 × 70 cm". */
export function paperName(id: PaperId, lang: "ar" | "en"): string {
  if (!id.startsWith("F")) return id;
  const [w, h] = PAPERS[id].mm.map((mm) => mm / 10);
  return lang === "ar" ? `${w} × ${h} سم` : `${w} × ${h} cm`;
}

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/** Where every card sits on the canvas (reference cards are stored relative to their host). */
export function absolutePositions(nodes: GraphNode[]): Map<string, Rect> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Rect>();
  for (const n of nodes) {
    const host = n.parentId ? byId.get(n.parentId) : undefined;
    out.set(n.id, { x: n.position.x + (host?.position.x ?? 0), y: n.position.y + (host?.position.y ?? 0), width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  return out;
}

/** How a tree in canvas units lands on a page. */
export type View = {
  /** Page x of canvas x = 0, in points from the left edge. */
  left: number;
  /** Page distance from the top edge of canvas y = 0, in points. */
  top: number;
  /** Points per canvas unit. */
  scale: number;
};
