/**
 * How the whole family is printed: at a chosen name size, split across as many
 * sheets as it takes, each overlapping its neighbour a little so the pages can
 * be cut and joined into one poster. Pure (no browser, no PDF library), so the
 * dialog can say how many pages before anything is generated.
 */

import type { Rect } from "@/lib/graph/geometry";
import { LANE_STEP, NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import type { GraphEdge, GraphNode } from "@/lib/graph/transform";

export type PaperId = "A4" | "A3" | "A2" | "A1" | "A0";

/** ISO A sizes in PDF points (1 pt = 1/72 inch), short side first, plus millimetres to show people. */
export const PAPERS: Record<PaperId, { short: number; long: number; mm: [number, number] }> = {
  A4: { short: 595.28, long: 841.89, mm: [210, 297] },
  A3: { short: 841.89, long: 1190.55, mm: [297, 420] },
  A2: { short: 1190.55, long: 1683.78, mm: [420, 594] },
  A1: { short: 1683.78, long: 2383.94, mm: [594, 841] },
  A0: { short: 2383.94, long: 3370.39, mm: [841, 1189] },
};
export const PAPER_IDS: PaperId[] = ["A4", "A3", "A2", "A1", "A0"];

export type NameSize = "large" | "medium" | "small";
/** Printed size of a person's name, in points: 11 reads from a step back, 6 only up close. */
export const NAME_SIZES: Record<NameSize, number> = { large: 11, medium: 8, small: 6 };
export const NAME_SIZE_IDS: NameSize[] = ["large", "medium", "small"];

/** Size of a printed name, in canvas units (a card is NODE_WIDTH units across). */
export const NAME_UNITS = 21;
/** Room above the tree for the title, in canvas units. */
export const HEADER_UNITS = 320;
/** Room for leaves that reach past the outermost cards. */
const LEAF_PAD = 32;

const MM = 72 / 25.4;
/** White border on every sheet: home printers can't print to the edge, and it holds the page labels. */
export const PAGE_MARGIN = 12 * MM;
/** How much of each page repeats on the next one, so the joins can overlap. */
export const PAGE_OVERLAP = 10 * MM;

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

/** Everything that gets printed, title included, in canvas units. */
export function posterBounds(nodes: GraphNode[], edges: GraphEdge[]): Bounds {
  const rects = [...absolutePositions(nodes).values()];
  if (rects.length === 0) return { minX: 0, minY: -HEADER_UNITS, maxX: NODE_WIDTH, maxY: NODE_HEIGHT };
  const lane = Math.max(0, ...edges.map((e) => e.data?.lane ?? 0));
  const minX = Math.min(...rects.map((r) => r.x)) - LEAF_PAD;
  const maxX = Math.max(...rects.map((r) => r.x)) + NODE_WIDTH + LEAF_PAD;
  // The title is wide: a small family still has room for it.
  const middle = (minX + maxX) / 2;
  const half = Math.max((maxX - minX) / 2, TITLE_UNITS.width / 2 + 60);
  return {
    minX: middle - half,
    maxX: middle + half,
    minY: Math.min(...rects.map((r) => r.y)) - LEAF_PAD - HEADER_UNITS,
    maxY: Math.max(...rects.map((r) => r.y)) + NODE_HEIGHT + LEAF_PAD + lane * LANE_STEP,
  };
}

/** The title block, in canvas units: centred over the tree, at the top of the poster. */
export const TITLE_UNITS = { width: 1500, height: 230 };

/** One printed sheet: which slice of the poster it shows, and how. */
export type View = {
  /** Page x of canvas x = 0, in points from the left edge. */
  left: number;
  /** Page distance from the top edge of canvas y = 0, in points. */
  top: number;
  /** Points per canvas unit. */
  scale: number;
  /** The part of the canvas this sheet shows (null = all of it). */
  visible: Bounds | null;
};

export type TilePlan = {
  paper: PaperId;
  orientation: "portrait" | "landscape";
  pageWidth: number;
  pageHeight: number;
  /** Points per canvas unit. */
  scale: number;
  columns: number;
  rows: number;
  /** Sheets with the tree on them. */
  tiles: number;
  /** Everything in the PDF: the tiles, plus a map page when there is more than one. */
  pages: number;
  /** The finished poster once joined, in millimetres. */
  posterMm: [number, number];
  /** Page area for content (inside the margins), in points. */
  contentWidth: number;
  contentHeight: number;
  /** Where the poster starts inside the joined sheets (it is centred), in points. */
  offsetX: number;
  offsetY: number;
  bounds: Bounds;
};

function planOn(b: Bounds, paper: PaperId, scale: number, pageWidth: number, pageHeight: number): Omit<TilePlan, "orientation"> {
  const w = (b.maxX - b.minX) * scale;
  const h = (b.maxY - b.minY) * scale;
  const contentWidth = pageWidth - 2 * PAGE_MARGIN;
  const contentHeight = pageHeight - 2 * PAGE_MARGIN;
  const across = (size: number, room: number) => Math.max(1, Math.ceil((size - PAGE_OVERLAP) / (room - PAGE_OVERLAP)));
  const columns = across(w, contentWidth);
  const rows = across(h, contentHeight);
  const tiles = columns * rows;
  const joinedW = columns * (contentWidth - PAGE_OVERLAP) + PAGE_OVERLAP;
  const joinedH = rows * (contentHeight - PAGE_OVERLAP) + PAGE_OVERLAP;
  return {
    paper,
    pageWidth,
    pageHeight,
    scale,
    columns,
    rows,
    tiles,
    pages: tiles > 1 ? tiles + 1 : 1,
    posterMm: [Math.round(w / MM), Math.round(h / MM)],
    contentWidth,
    contentHeight,
    offsetX: (joinedW - w) / 2,
    // One row of sheets: centre the tree on them. Several rows: start at the top, spare room at the bottom.
    offsetY: rows === 1 ? (joinedH - h) / 2 : 0,
    bounds: b,
  };
}

/** Fewest sheets wins, whichever way up; a tie prints landscape. */
export function planTiles(b: Bounds, paper: PaperId, nameSize: NameSize): TilePlan {
  const scale = NAME_SIZES[nameSize] / NAME_UNITS;
  const { short, long } = PAPERS[paper];
  const landscape = planOn(b, paper, scale, long, short);
  const portrait = planOn(b, paper, scale, short, long);
  return portrait.tiles < landscape.tiles ? { ...portrait, orientation: "portrait" } : { ...landscape, orientation: "landscape" };
}

/** The sheet in `column`, `row` (both from 0): its slice of the poster, at full size. */
export function tileView(plan: TilePlan, column: number, row: number): View {
  const stepX = plan.contentWidth - PAGE_OVERLAP;
  const stepY = plan.contentHeight - PAGE_OVERLAP;
  const left = PAGE_MARGIN + plan.offsetX - plan.bounds.minX * plan.scale - column * stepX;
  const top = PAGE_MARGIN + plan.offsetY - plan.bounds.minY * plan.scale - row * stepY;
  return {
    left,
    top,
    scale: plan.scale,
    visible: {
      minX: (PAGE_MARGIN - left) / plan.scale,
      maxX: (PAGE_MARGIN + plan.contentWidth - left) / plan.scale,
      minY: (PAGE_MARGIN - top) / plan.scale,
      maxY: (PAGE_MARGIN + plan.contentHeight - top) / plan.scale,
    },
  };
}

/** The whole poster shrunk into a box on a page (the map page), in points from the top-left. */
export function mapView(b: Bounds, box: { x: number; y: number; width: number; height: number }): View {
  const scale = Math.min(box.width / (b.maxX - b.minX), box.height / (b.maxY - b.minY));
  return {
    scale,
    left: box.x + (box.width - (b.maxX - b.minX) * scale) / 2 - b.minX * scale,
    top: box.y + (box.height - (b.maxY - b.minY) * scale) / 2 - b.minY * scale,
    visible: null,
  };
}

/** Does a box (canvas units) show on this sheet? */
export function isVisible(view: View, box: Bounds): boolean {
  const v = view.visible;
  return !v || (box.maxX >= v.minX && box.minX <= v.maxX && box.maxY >= v.minY && box.minY <= v.maxY);
}
