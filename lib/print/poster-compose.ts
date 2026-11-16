/**
 * How the family is arranged on one printed sheet.
 *
 * The tree on screen is one long row per generation: far wider than any paper.
 * Rather than shrink it or slice it into pages to tape together, this folds the
 * tree along family lines. The top of the tree stays connected (the "crown");
 * a big family further down moves into its own numbered panel, and the person
 * it hangs from keeps a card in the crown with the same number. The panels are
 * then packed in rows under the crown so the whole thing has the paper's shape,
 * which is what lets names print large.
 *
 * Every block (crown or panel) is laid out by the same code as the tree on
 * screen, so couples, vines and marriage order look exactly as they do there.
 *
 * Pure: no DOM, no PDF library. The dialog calls this to show a preview and to
 * recommend a paper size; the PDF builder draws exactly what it returns.
 */

import { clusterForest } from "@/lib/graph/layout";
import { LANE_STEP, NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import { buildGraphElements, type GraphEdge, type GraphNode, type PersonInput, type RelationshipInput } from "@/lib/graph/transform";
import { buildFamilyModel, type Cluster, type FamilyModel, type Union } from "@/lib/graph/units";
import { getNameParts } from "@/lib/utils";
import { PAPERS, absolutePositions, type Bounds, type PaperId } from "./poster-layout";

type Lang = "ar" | "en";

/**
 * Size of a person's given name on a printed card, in canvas units (a card is
 * NODE_WIDTH × NODE_HEIGHT). Larger than on screen: the family name, which most
 * people on a family poster share, only prints when it differs, so the given
 * name has that room.
 */
export const PRINT_NAME_UNITS = 28;

/** Room for leaves that reach past the outermost cards, in canvas units. */
const LEAF_PAD = 32;
/** Inside a panel: padding around the tree, and the room taken by its heading. */
export const PANEL_PAD = 44;
export const PANEL_HEADING = 92;
/** Gaps between panels, in canvas units. */
const COLUMN_GAP = 56;
const ROW_GAP = 64;
/** Root trees this small (a few relatives by marriage) share one panel. */
const TINY_TREE = 3;

const MM = 72 / 25.4;
/** White edge of the sheet (home printers can't print to the edge), then the drawn frame. */
export const SHEET_MARGIN = 12 * MM;
export const FRAME_INSET = 7 * MM;

/** Accent colours for numbered families: each prints well on white and has a light tint for its panel. */
export const PANEL_TONES = [
  { ink: "#2F6B3F", tint: "#EEF5EC" },
  { ink: "#8A3550", tint: "#F8EDF1" },
  { ink: "#2F5F8E", tint: "#EAF1F8" },
  { ink: "#8A5A1F", tint: "#F7F0E4" },
  { ink: "#5B4290", tint: "#F1EDF8" },
  { ink: "#24727A", tint: "#E8F4F4" },
  { ink: "#7A4A30", tint: "#F5EEE9" },
  { ink: "#6B6A2A", tint: "#F3F3E5" },
] as const;
export type PanelTone = (typeof PANEL_TONES)[number];

/** One laid-out family block, in canvas units (before it is placed on a sheet). */
export type Block = {
  id: string;
  kind: "crown" | "panel" | "others";
  /** Given names of the couple (or person) the panel is "the family of". */
  heads: string[];
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** The tree inside, with room for leaves and low marriage lines. */
  bounds: Bounds;
  /** Person card in this block → the block id of the panel that continues their family. */
  stubs: Map<string, string>;
  /** People whose full card is in this block (not copies or "see family" cards). */
  members: string[];
};

export type PlacedBlock = {
  block: Block;
  /** Family number (1, 2, …) shown on the panel and on the card it continues from; null for the crown. */
  number: number | null;
  tone: PanelTone | null;
  /** Person card in this block → the number of the panel that continues their family. */
  seeFamily: Map<string, number>;
  /** The panel's box on the page, in points from the top-left. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Page position of canvas (0, 0) for this block's tree, and points per canvas unit. */
  left: number;
  top: number;
  scale: number;
};

export type Composition = {
  paper: PaperId;
  orientation: "portrait" | "landscape";
  pageWidth: number;
  pageHeight: number;
  /** Points per canvas unit, the same for every block. */
  scale: number;
  /** Printed size of a person's name, in points. */
  namePt: number;
  frame: { x: number; y: number; width: number; height: number };
  title: { x: number; y: number; width: number; height: number };
  footer: { x: number; y: number; width: number; height: number };
  blocks: PlacedBlock[];
  /** Panels the tree was folded into (excluding the crown). */
  folds: number;
};

// ── The family as a forest of clusters ──────────────────────────────────────

type Forest = {
  model: FamilyModel;
  byCluster: Map<string, Cluster>;
  /** Children clusters of each cluster, left to right. */
  children: Map<string, string[]>;
  roots: string[];
  /** People whose full card is in each cluster. */
  owned: Map<string, string[]>;
  /** People in each cluster and everything under it. */
  size: Map<string, number>;
  unionOfPair: Map<string, Union>;
};

const pairOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

function forestOf(people: PersonInput[], relationships: RelationshipInput[]): Forest {
  const model = buildFamilyModel(people, relationships);
  const { groups, roots } = clusterForest(model);
  const byCluster = new Map(model.clusters.map((c) => [c.id, c]));
  const children = new Map<string, string[]>();
  for (const c of model.clusters) children.set(c.id, (groups.get(c.id) ?? []).flatMap((g) => g.children));
  const owned = new Map<string, string[]>();
  for (const c of model.clusters) owned.set(c.id, c.slots.flatMap((s) => (s.kind === "person" ? [s.personId] : [])));
  const size = new Map<string, number>();
  const measure = (cid: string): number => {
    const known = size.get(cid);
    if (known != null) return known;
    size.set(cid, 0); // cycle guard
    const n = (owned.get(cid)?.length ?? 0) + (children.get(cid) ?? []).reduce((sum, k) => sum + measure(k), 0);
    size.set(cid, n);
    return n;
  };
  for (const c of model.clusters) measure(c.id);
  const unionOfPair = new Map<string, Union>();
  for (const u of model.unions.values()) if (u.b) unionOfPair.set(pairOf(u.a, u.b), u);
  return { model, byCluster, children, roots, owned, size, unionOfPair };
}

/** Every cluster in `cid`'s family, itself included, stopping at `stopAt`. */
function subtree(f: Forest, cid: string, stopAt: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const stack = [cid];
  while (stack.length) {
    const c = stack.pop()!;
    if (seen.has(c)) continue;
    seen.add(c);
    out.push(c);
    for (const k of f.children.get(c) ?? []) if (!stopAt.has(k)) stack.push(k);
  }
  return out;
}

const givenName = (p: PersonInput | undefined, lang: Lang) => (p ? getNameParts(p, lang).given || (lang === "ar" ? "بدون اسم" : "Unnamed") : "");

/** The couple (or person) a cluster is "the family of": its people and partner copies, left to right. */
function headsOf(f: Forest, cid: string, byId: Map<string, PersonInput>, lang: Lang): string[] {
  const c = f.byCluster.get(cid);
  if (!c) return [];
  const core = c.slots.findIndex((s) => s.kind === "person" && s.personId === c.coreId);
  // The person born into the family first, then partners nearest them first.
  const order = c.slots.map((s, i) => ({ s, d: Math.abs(i - core) })).sort((a, b) => a.d - b.d);
  return order.slice(0, 3).map(({ s }) => givenName(byId.get(s.personId), lang)).filter(Boolean);
}

/**
 * The people and relationships of one block: everyone whose card sits in
 * `region`, the partners of couples drawn there (as copies when their own card
 * is elsewhere), and a lone card for the person each folded family hangs from.
 * Links that reach outside the block are dropped, so it lays out on its own.
 */
function blockInput(
  f: Forest,
  region: ReadonlySet<string>,
  stubClusters: string[],
  people: Map<string, PersonInput>,
  relationships: RelationshipInput[],
) {
  const owned = new Set([...region].flatMap((cid) => f.owned.get(cid) ?? []));
  const stubOf = new Map<string, string>();
  for (const cid of stubClusters) {
    const core = f.byCluster.get(cid)?.coreId;
    if (core && !owned.has(core)) stubOf.set(core, cid);
  }
  const foreign = new Set<string>();
  for (const [unionId, at] of f.model.drawnAt) {
    if (!region.has(at.clusterId)) continue;
    const u = f.model.unions.get(unionId)!;
    for (const pid of [u.a, u.b]) if (pid && !owned.has(pid) && !stubOf.has(pid)) foreign.add(pid);
  }
  const inBlock = new Set([...owned, ...stubOf.keys(), ...foreign]);
  const keepParent = (id: string | null) => (id && inBlock.has(id) ? id : null);
  const subset: PersonInput[] = [];
  for (const id of inBlock) {
    const p = people.get(id);
    if (!p) continue;
    subset.push({
      ...p,
      // Manual nudges belong to the screen layout; a copy of someone sits beside their partner, not under their parents.
      pos_x: null,
      pos_y: null,
      father_id: foreign.has(id) ? null : keepParent(p.father_id),
      mother_id: foreign.has(id) ? null : keepParent(p.mother_id),
    });
  }
  const rels = relationships.filter((r) => {
    if (!inBlock.has(r.person_a_id) || !inBlock.has(r.person_b_id)) return false;
    if (r.type === "spouse") {
      const u = f.unionOfPair.get(pairOf(r.person_a_id, r.person_b_id));
      const at = u ? f.model.drawnAt.get(u.id) : undefined;
      return !!at && region.has(at.clusterId);
    }
    return owned.has(r.person_a_id) && owned.has(r.person_b_id);
  });
  return { subset, rels, owned, foreign, stubOf };
}

function treeBounds(nodes: GraphNode[], edges: GraphEdge[]): Bounds {
  const rects = [...absolutePositions(nodes).values()];
  if (rects.length === 0) return { minX: 0, minY: 0, maxX: NODE_WIDTH, maxY: NODE_HEIGHT };
  const lane = Math.max(0, ...edges.map((e) => e.data?.lane ?? 0));
  return {
    minX: Math.min(...rects.map((r) => r.x)) - LEAF_PAD,
    maxX: Math.max(...rects.map((r) => r.x)) + NODE_WIDTH + LEAF_PAD,
    minY: Math.min(...rects.map((r) => r.y)) - LEAF_PAD,
    maxY: Math.max(...rects.map((r) => r.y)) + NODE_HEIGHT + LEAF_PAD + lane * LANE_STEP,
  };
}

// ── Folding ─────────────────────────────────────────────────────────────────

/**
 * Where to fold. Either every family `depth` steps below the top with at least
 * `minSize` people (and again inside panels, `levels` deep), or a size budget:
 * the biggest families move out until no block has more than `budget` people.
 */
type FoldRule = { depth: number; minSize: number; levels: number } | { budget: number } | null;

const FOLD_RULES: FoldRule[] = [
  null,
  ...[1, 2, 3].flatMap((depth) => [3, 8, 20].flatMap((minSize) => [1, 2].map((levels) => ({ depth, minSize, levels })))),
  ...[6, 9, 12, 16, 20, 26, 34, 45, 60, 80, 110].map((budget) => ({ budget })),
];

/** Clusters to fold out of the region under `head`, by the rule. */
function foldsUnder(f: Forest, head: string, rule: NonNullable<FoldRule>): string[] {
  const hasKids = (c: string) => (f.children.get(c) ?? []).length > 0;
  if ("budget" in rule) {
    // Largest first: moving a big family out leaves a block of a sensible size behind.
    const out: string[] = [];
    let remaining = f.size.get(head) ?? 0;
    const frontier = [...(f.children.get(head) ?? [])];
    while (remaining > rule.budget && frontier.length > 0) {
      frontier.sort((a, b) => (f.size.get(b) ?? 0) - (f.size.get(a) ?? 0));
      const c = frontier.shift()!;
      if (hasKids(c) && (f.size.get(c) ?? 0) >= 3) {
        out.push(c);
        remaining -= f.size.get(c) ?? 0;
      } else {
        frontier.push(...(f.children.get(c) ?? []));
      }
    }
    return out;
  }
  const out: string[] = [];
  let level = [head];
  for (let d = 0; d < rule.depth; d++) level = level.flatMap((c) => f.children.get(c) ?? []);
  for (const c of level) if (hasKids(c) && (f.size.get(c) ?? 0) >= rule.minSize) out.push(c);
  return out;
}
const levelsOf = (rule: FoldRule) => (rule == null ? 0 : "budget" in rule ? Infinity : rule.levels);

/** One way of folding the family. In Arabic, panels are numbered from the right, the way the page is read. */
export type Plan = { blocks: Block[]; rule: FoldRule; rtl: boolean };

/**
 * Every way of folding this family worth trying, each laid out block by block.
 * Doesn't depend on the paper, so the dialog works this out once and then asks
 * how each paper size fits.
 */
export function planFolds(people: PersonInput[], relationships: RelationshipInput[], lang: Lang): Plan[] {
  if (people.length === 0) return [];
  const byId = new Map(people.map((p) => [p.id, p]));
  const f = forestOf(people, relationships);

  // The biggest tree is the crown; other sizeable trees are panels; the smallest share one.
  const rootTrees = f.roots.map((r) => ({ root: r, size: f.size.get(r) ?? 0 })).sort((a, b) => b.size - a.size || (a.root < b.root ? -1 : 1));
  const [main, ...rest] = rootTrees;
  const bigRoots = rest.filter((t) => t.size > TINY_TREE).map((t) => t.root);
  const tinyRoots = rest.filter((t) => t.size <= TINY_TREE).map((t) => t.root);

  const cache = new Map<string, Block>();
  const makeBlock = (id: string, kind: Block["kind"], region: string[], stubs: string[], heads: string[]): Block => {
    const key = `${kind}:${id}:${[...stubs].sort().join(",")}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const regionSet = new Set(region);
    const { subset, rels, owned, foreign, stubOf } = blockInput(f, regionSet, stubs, byId, relationships);
    const { nodes, edges } = buildGraphElements(subset, rels, lang);
    for (const n of nodes) {
      // A partner whose own card is elsewhere prints as a copy, like the dashed copies on screen.
      if (n.type === "person" && foreign.has(n.id)) n.data = { ...n.data, refOf: n.id };
    }
    const block: Block = {
      id,
      kind,
      heads,
      nodes,
      edges,
      bounds: treeBounds(nodes, edges),
      stubs: stubOf,
      members: [...owned],
    };
    cache.set(key, block);
    return block;
  };

  const plans: Plan[] = [];
  const seen = new Set<string>();
  for (const rule of FOLD_RULES) {
    const blocks: Block[] = [];
    // Fold a family (head cluster) into blocks: its own region plus panels for what folds out of it.
    const fold = (head: string, kind: Block["kind"], levelsLeft: number, heads: string[]) => {
      const folds = rule && levelsLeft > 0 ? foldsUnder(f, head, rule) : [];
      const region = subtree(f, head, new Set(folds));
      const block = makeBlock(head, kind, region, folds, heads);
      blocks.push(block);
      for (const c of folds) fold(c, "panel", levelsLeft - 1, headsOf(f, c, byId, lang));
    };
    if (main) fold(main.root, "crown", levelsOf(rule), []);
    for (const r of bigRoots) fold(r, "panel", levelsOf(rule), headsOf(f, r, byId, lang));
    if (tinyRoots.length > 0) {
      const region = tinyRoots.flatMap((r) => subtree(f, r));
      blocks.push(makeBlock("others", "others", region, [], []));
    }
    const signature = blocks.map((b) => b.id).join("/");
    if (seen.has(signature)) continue;
    seen.add(signature);
    plans.push({ blocks, rule, rtl: lang === "ar" });
  }
  return plans;
}

// ── Fitting a plan onto a sheet ─────────────────────────────────────────────

type Item = { block: Block; w: number; h: number };

const itemOf = (block: Block): Item => {
  const w = block.bounds.maxX - block.bounds.minX;
  const h = block.bounds.maxY - block.bounds.minY;
  return block.kind === "crown" ? { block, w, h } : { block, w: w + 2 * PANEL_PAD, h: h + PANEL_HEADING + 2 * PANEL_PAD };
};

type Packed = { rows: Item[][]; width: number; height: number };

/** Panels in rows no wider than `limit` (canvas units), under the crown. */
function shelf(crown: Item | null, panels: Item[], limit: number): Packed {
  const rows: Item[][] = [];
  let row: Item[] = [];
  let rowW = 0;
  for (const it of panels) {
    const add = row.length === 0 ? it.w : rowW + COLUMN_GAP + it.w;
    if (row.length > 0 && add > limit) {
      rows.push(row);
      row = [it];
      rowW = it.w;
    } else {
      row.push(it);
      rowW = add;
    }
  }
  if (row.length) rows.push(row);
  const rowWidth = (r: Item[]) => r.reduce((s, it) => s + it.w, 0) + COLUMN_GAP * (r.length - 1);
  const width = Math.max(crown?.w ?? 0, ...rows.map(rowWidth));
  const height = (crown?.h ?? 0) + rows.reduce((s, r) => s + Math.max(...r.map((it) => it.h)), 0) + ROW_GAP * (rows.length + (crown ? 1 : 0) - 1);
  return { rows, width, height: Math.max(height, 1) };
}

/** The area for the family on a sheet, and the title and footer bands, in points. */
function sheetBoxes(pageWidth: number, pageHeight: number) {
  const short = Math.min(pageWidth, pageHeight);
  const frame = { x: SHEET_MARGIN, y: SHEET_MARGIN, width: pageWidth - 2 * SHEET_MARGIN, height: pageHeight - 2 * SHEET_MARGIN };
  const inner = { x: frame.x + FRAME_INSET, y: frame.y + FRAME_INSET, width: frame.width - 2 * FRAME_INSET, height: frame.height - 2 * FRAME_INSET };
  const titleH = short * 0.085;
  const footerH = short * 0.03;
  const gap = short * 0.015;
  return {
    frame,
    title: { x: inner.x, y: inner.y, width: inner.width, height: titleH },
    footer: { x: inner.x, y: inner.y + inner.height - footerH, width: inner.width, height: footerH },
    area: { x: inner.x, y: inner.y + titleH + gap, width: inner.width, height: inner.height - titleH - footerH - 2 * gap },
  };
}

/** The best way to pack these blocks into a box: the largest scale, and the rows that give it. */
function bestPack(blocks: Block[], box: { width: number; height: number }): { scale: number; packed: Packed; crown: Item | null } {
  const items = blocks.map(itemOf);
  const crown = items.find((it) => it.block.kind === "crown") ?? null;
  const panels = items.filter((it) => it !== crown);
  let best: { scale: number; packed: Packed } | null = null;
  const consider = (limit: number) => {
    const packed = shelf(crown, panels, limit);
    const scale = Math.min(box.width / packed.width, box.height / packed.height);
    if (!best || scale > best.scale * 1.0001) best = { scale, packed };
  };
  const widest = Math.max(1, ...items.map((it) => it.w));
  const total = panels.reduce((s, it) => s + it.w + COLUMN_GAP, 0);
  const steps = 48;
  for (let i = 0; i <= steps; i++) consider(widest * Math.pow(Math.max(1, total / widest), i / steps));
  consider(widest);
  const found = best as unknown as { scale: number; packed: Packed };
  return { ...found, crown };
}

/** Posters print landscape: wide like the tree itself, and the way most frames hang above a sofa or a sideboard. */
export const ORIENTATIONS: readonly ("portrait" | "landscape")[] = ["landscape"];

/** Lays one plan out on one sheet. */
function fitPlan(plan: Plan, paper: PaperId): Composition | null {
  if (plan.blocks.length === 0) return null;
  const { short, long } = PAPERS[paper];
  let best: Composition | null = null;
  for (const orientation of ORIENTATIONS) {
    const pageWidth = orientation === "portrait" ? short : long;
    const pageHeight = orientation === "portrait" ? long : short;
    const boxes = sheetBoxes(pageWidth, pageHeight);
    const { scale, packed, crown } = bestPack(plan.blocks, boxes.area);
    if (best && scale <= best.scale) continue;

    // Centre everything in the area; each row of panels spreads to the full width.
    const usedW = packed.width * scale;
    const usedH = packed.height * scale;
    const x0 = boxes.area.x + (boxes.area.width - usedW) / 2;
    // A little above the middle: spare room sits under the tree, where the eye expects it.
    let y = boxes.area.y + (boxes.area.height - usedH) * 0.38;
    const placed: PlacedBlock[] = [];
    const place = (it: Item, x: number, top: number, width: number, height: number, number: number | null) => {
      const b = it.block.bounds;
      const treeW = (b.maxX - b.minX) * scale;
      const headRoom = it.block.kind === "crown" ? 0 : (PANEL_PAD + PANEL_HEADING) * scale;
      placed.push({
        block: it.block,
        number,
        tone: number == null ? null : PANEL_TONES[(number - 1) % PANEL_TONES.length],
        x,
        y: top,
        width,
        height,
        left: x + (width - treeW) / 2 - b.minX * scale,
        top: top + headRoom - b.minY * scale,
        scale,
        seeFamily: new Map(),
      });
    };
    if (crown) {
      place(crown, x0 + (usedW - crown.w * scale) / 2, y, crown.w * scale, crown.h * scale, null);
      y += (crown.h + ROW_GAP) * scale;
    }
    let number = 0;
    for (const row of packed.rows) {
      const rowH = Math.max(...row.map((it) => it.h));
      const natural = row.reduce((s, it) => s + it.w, 0) + COLUMN_GAP * (row.length - 1);
      // A row that is nearly full stretches to the edges; a short one stays its size, centred.
      const stretch = natural / packed.width > 0.8 ? (packed.width - COLUMN_GAP * (row.length - 1)) / (natural - COLUMN_GAP * (row.length - 1)) : 1;
      const rowW = row.reduce((s, it) => s + it.w * stretch, 0) + COLUMN_GAP * (row.length - 1);
      let x = x0 + ((packed.width - rowW) / 2) * scale;
      for (const it of row) {
        number++;
        const width = it.w * stretch * scale;
        place(it, plan.rtl ? 2 * x0 + usedW - x - width : x, y, width, rowH * scale, number);
        x += (it.w * stretch + COLUMN_GAP) * scale;
      }
      y += (rowH + ROW_GAP) * scale;
    }
    // Numbers follow reading order; the "see family" cards point at those numbers.
    const numberOf = new Map(placed.filter((p) => p.number != null).map((p) => [p.block.id, p.number!]));
    for (const p of placed) for (const [pid, target] of p.block.stubs) {
      const n = numberOf.get(target);
      if (n != null) p.seeFamily.set(pid, n);
    }

    best = {
      paper,
      orientation,
      pageWidth,
      pageHeight,
      scale,
      namePt: PRINT_NAME_UNITS * scale,
      frame: boxes.frame,
      title: boxes.title,
      footer: boxes.footer,
      blocks: placed,
      folds: placed.filter((p) => p.block.kind !== "crown").length,
    };
  }
  return best;
}

/** Names this big read from a step back. */
const WALL_PT = 10;
/** Past this, larger names aren't worth splitting the tree for. */
const ENOUGH_PT = 12;
/**
 * Every panel makes the poster a little busier to read, so a fold has to earn
 * its place: each one costs this share of the name size when choosing.
 */
const PANEL_COST = 0.0035;
const worth = (c: Composition) => Math.min(c.namePt, ENOUGH_PT) * Math.max(0.5, 1 - PANEL_COST * c.folds);

/**
 * The best composition of this family on this paper. A family that reads well
 * on the wall as one connected tree prints that way. Otherwise: large names,
 * without more panels than they're worth.
 */
export function composeOn(plans: Plan[], paper: PaperId): Composition | null {
  const fitted = plans.map((plan) => fitPlan(plan, paper)).filter((c): c is Composition => !!c);
  if (fitted.length === 0) return null;
  const whole = fitted.filter((c) => c.folds === 0 && c.namePt >= WALL_PT);
  if (whole.length > 0) return whole.reduce((a, b) => (b.scale > a.scale ? b : a));
  return fitted.reduce((a, b) => (worth(b) > worth(a) || (worth(b) === worth(a) && b.folds < a.folds) ? b : a));
}

export function composePoster(people: PersonInput[], relationships: RelationshipInput[], paper: PaperId, lang: Lang): Composition | null {
  return composeOn(planFolds(people, relationships, lang), paper);
}

// ── How readable, in words ──────────────────────────────────────────────────

export type Readability = "wall" | "close" | "small" | "unreadable";
/** Names of 10 pt read from a step back; 7 pt up close; under 5 pt not at all. */
export function readability(namePt: number): Readability {
  if (namePt >= 10) return "wall";
  if (namePt >= 7) return "close";
  if (namePt >= 5) return "small";
  return "unreadable";
}

// ── Choosing which families to print ────────────────────────────────────────

export type FamilyGroup = {
  /** Cluster id. */
  id: string;
  /** "Karim and Huda": the couple (or person) the family is named after. */
  heads: string[];
  /** The people in the couple, for searching by name. */
  headPeople: PersonInput[];
  generation: number;
  /** People in this family, counting everyone after them. */
  size: number;
  /** Cluster ids of the families this one sits inside, nearest first. */
  ancestors: string[];
};

/** Every family with children, oldest generation first, biggest first. */
export function familyGroups(people: PersonInput[], relationships: RelationshipInput[], lang: Lang): FamilyGroup[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  const f = forestOf(people, relationships);
  const { parentOf } = clusterForest(f.model);
  const out: FamilyGroup[] = [];
  for (const c of f.model.clusters) {
    if ((f.children.get(c.id) ?? []).length === 0) continue;
    const ancestors: string[] = [];
    for (let p = parentOf.get(c.id); p && !ancestors.includes(p); p = parentOf.get(p)) ancestors.push(p);
    out.push({
      id: c.id,
      heads: headsOf(f, c.id, byId, lang),
      headPeople: c.slots.map((s) => byId.get(s.personId)).filter((p): p is PersonInput => !!p),
      generation: f.model.generation.get(c.coreId) ?? 0,
      size: f.size.get(c.id) ?? 0,
      ancestors,
    });
  }
  return out.sort((a, b) => a.generation - b.generation || b.size - a.size || (a.id < b.id ? -1 : 1));
}

/** The family a person was born into (their parents' couple), or their own when their parents aren't on the tree. */
export function familyOfPerson(people: PersonInput[], relationships: RelationshipInput[], personId: string): { parents: string | null; grandparents: string | null } {
  const f = forestOf(people, relationships);
  const { parentOf } = clusterForest(f.model);
  const own = f.model.clusterOf.get(personId) ?? null;
  const parents = own ? parentOf.get(own) ?? null : null;
  return { parents, grandparents: parents ? parentOf.get(parents) ?? null : null };
}

/**
 * Just the chosen families: each family's people and everyone after them, with
 * the partners they married. Families inside another chosen one are already
 * included. Links to anyone left out are dropped.
 */
export function selectFamilies(
  people: PersonInput[],
  relationships: RelationshipInput[],
  groupIds: string[],
): { people: PersonInput[]; relationships: RelationshipInput[] } {
  const f = forestOf(people, relationships);
  const byId = new Map(people.map((p) => [p.id, p]));
  const region = new Set(groupIds.filter((id) => f.byCluster.has(id)).flatMap((id) => subtree(f, id)));
  const { subset, rels } = blockInput(f, region, [], byId, relationships);
  // Back in the tree's original order, so the result doesn't depend on the order families were ticked.
  const order = new Map(people.map((p, i) => [p.id, i]));
  return { people: subset.sort((a, b) => order.get(a.id)! - order.get(b.id)!), relationships: rels };
}
