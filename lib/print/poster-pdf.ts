/**
 * Builds the printable family tree PDF, in the browser, from the same layout
 * and the same vines as the canvas. The tree is printed at the name size the
 * reader chose, across as many sheets as it needs; each sheet overlaps its
 * neighbour so they can be cut and joined, and a map page shows where each
 * sheet goes. Lines, leaves and cards stay vector, so they are sharp at any
 * size. Photos are embedded at print resolution. Names are drawn by the
 * browser's own text engine and embedded at high resolution, which is what
 * makes Arabic join correctly and lets any script print in the site's fonts.
 * Load this module on demand: it pulls in the PDF library.
 */

import {
  PDFDocument,
  StandardFonts,
  appendBezierCurve,
  clip,
  closePath,
  endPath,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { EDGE_STYLES, GHOST_OPACITY, WIDOWED_GLYPH } from "@/lib/graph/edge-styles";
import { marriageLabel } from "@/lib/graph/family-view";
import { coupleLine, type Rect } from "@/lib/graph/geometry";
import { LANE_STEP, NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import { buildGraphElements, type GraphEdge, type GraphNode, type PersonInput, type RelationshipInput } from "@/lib/graph/transform";
import { BARK, LEAF_TONES, VEIN, VEIN_WIDTH, coupleVine, familyVineFromCards, linkVine, sprigVine, type VineArt } from "@/lib/graph/vines";
import { countGenerations } from "@/lib/people/stats";
import { avatarTone, initialsOf, lifeYears } from "@/lib/people/display";
import { PHOTO_SIZES } from "@/lib/storage/sign";
import { getNameParts } from "@/lib/utils";
import {
  NAME_UNITS,
  PAGE_MARGIN,
  PAGE_OVERLAP,
  TITLE_UNITS,
  absolutePositions,
  isVisible,
  mapView,
  planTiles,
  posterBounds,
  tileView,
  type Bounds,
  type NameSize,
  type PaperId,
  type TilePlan,
  type View,
} from "./poster-layout";

type Lang = "ar" | "en";
type Fonts = { sans: string; display: string };

export type PosterProgress = { stage: "photos" | "cards" | "pages" | "saving"; done: number; total: number };

export type PosterInput = {
  people: PersonInput[];
  relationships: RelationshipInput[];
  lang: Lang;
  paper: PaperId;
  nameSize: NameSize;
  /** Today's date, already worded for the reader. */
  printedOn: string;
  onProgress?: (p: PosterProgress) => void;
  /** Stop early (the reader closed the dialog). */
  cancelled?: () => boolean;
};

export type PosterResult = { bytes: Uint8Array; missingPhotos: number; pages: number };

export class PosterCancelled extends Error {}

// ── Card design, in canvas units (a card is NODE_WIDTH × NODE_HEIGHT) ────────
const CARD_RADIUS = 16;
const AVATAR_R = 29;
const AVATAR_CY = 6 + AVATAR_R;
const LABEL_TOP = AVATAR_CY + AVATAR_R + 3;
const LABEL_W = NODE_WIDTH - 12;
const LABEL_H = NODE_HEIGHT - LABEL_TOP - 3;
const INK = "#241517";
const MUTED = "#6B5B5E";
const PRIMARY = "#7A1631";
const CUT = "#8A7A7C";

/** Below this, zooming in on screen turns names to mush, whatever the paper size. */
const MIN_PX_PER_UNIT = 3.2;
const MAX_PX_PER_UNIT = 10;
const PRINT_DPI = 300;
const MIN_PHOTO_PX = 192;
const PHOTO_WORKERS = 6;
const PHOTO_TIMEOUT_MS = 20_000;

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));
const canvasPng = (c: HTMLCanvasElement) =>
  new Promise<ArrayBuffer>((resolve, reject) => c.toBlob((b) => (b ? b.arrayBuffer().then(resolve, reject) : reject(new Error("canvas"))), "image/png"));

type Line = { text: string; size: number; weight: number; color: string; display?: boolean; wrap?: boolean; align?: "center" | "start" };

/** Reads the site's font stacks, and waits until the faces these words need have loaded. */
async function prepareFonts(texts: string[]): Promise<Fonts> {
  const css = getComputedStyle(document.documentElement);
  const arabic = css.getPropertyValue("--font-arabic").trim();
  const stack = (name: string) => [css.getPropertyValue(name).trim(), arabic, "system-ui", "sans-serif"].filter(Boolean).join(", ");
  const sans = stack("--font-sans");
  const display = stack("--font-display");
  const sample = texts.join(" ").slice(0, 20_000);
  await Promise.allSettled([
    document.fonts.load(`700 20px ${sans}`, sample),
    document.fonts.load(`500 20px ${sans}`, sample),
    document.fonts.load(`700 20px ${display}`, sample),
  ]);
  await document.fonts.ready;
  return { sans, display };
}

/** Shrink a line to fit its width. A name always prints in full; only other words may lose their end. */
function fitLine(ctx: CanvasRenderingContext2D, line: Line, family: string, maxWidth: number): { text: string; font: string } {
  let size = line.size;
  const fontAt = (s: number) => `${line.weight} ${s}px ${family}`;
  ctx.font = fontAt(size);
  const width = ctx.measureText(line.text).width;
  if (width > maxWidth) {
    size = line.wrap ? (size * maxWidth) / width : Math.max(line.size * 0.58, (size * maxWidth) / width);
    ctx.font = fontAt(size);
  }
  if (line.wrap) return { text: line.text, font: ctx.font };
  let text = line.text;
  while (text.length > 1 && ctx.measureText(text).width > maxWidth) {
    text = `${Array.from(text).slice(0, -2).join("")}…`;
  }
  return { text, font: ctx.font };
}

/** A long name takes two lines, split between words as evenly as it can be. */
function wrapLine(ctx: CanvasRenderingContext2D, line: Line, family: string, pxPerU: number, maxWidth: number): Line[] {
  const words = line.text.trim().split(/\s+/);
  if (!line.wrap || words.length < 2) return [line];
  ctx.font = `${line.weight} ${line.size * pxPerU}px ${family}`;
  if (ctx.measureText(line.text).width <= maxWidth) return [line];
  let best = 1;
  let bestWidest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const widest = Math.max(ctx.measureText(words.slice(0, i).join(" ")).width, ctx.measureText(words.slice(i).join(" ")).width);
    if (widest < bestWidest) {
      bestWidest = widest;
      best = i;
    }
  }
  const size = line.size * 0.8;
  return [
    { ...line, text: words.slice(0, best).join(" "), size },
    { ...line, text: words.slice(best).join(" "), size },
  ];
}

/** A transparent PNG holding lines of text, in the reader's direction (centred unless a line says otherwise). */
function textImage(lines: Line[], widthU: number, heightU: number, pxPerU: number, fonts: Fonts, lang: Lang) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(widthU * pxPerU));
  canvas.height = Math.max(1, Math.ceil(heightU * pxPerU));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.direction = lang === "ar" ? "rtl" : "ltr";
  ctx.textBaseline = "middle";
  const gap = 1.22;
  const wrapped = lines.flatMap((line) => wrapLine(ctx, line, line.display ? fonts.display : fonts.sans, pxPerU, widthU * pxPerU * 0.98));
  // A wrapped name can need more room than the card has: everything steps down together.
  const needed = wrapped.reduce((sum, l) => sum + l.size * gap, 0);
  const fitHeight = Math.min(1, heightU / needed);
  const laidOut = wrapped.map((l) => ({ ...l, size: l.size * fitHeight }));
  const total = needed * fitHeight;
  let y = (heightU - total) / 2;
  for (const line of laidOut) {
    const fitted = fitLine(ctx, { ...line, size: line.size * pxPerU }, line.display ? fonts.display : fonts.sans, widthU * pxPerU * 0.98);
    ctx.font = fitted.font;
    ctx.fillStyle = line.color;
    ctx.textAlign = line.align ?? "center";
    const x = line.align === "start" ? (lang === "ar" ? widthU * pxPerU : 0) : (widthU * pxPerU) / 2;
    ctx.fillText(fitted.text, x, (y + (line.size * gap) / 2) * pxPerU);
    y += line.size * gap;
  }
  return canvasPng(canvas);
}

/**
 * Adds a picture to the PDF right away. Left to itself the library keeps every
 * decoded picture in memory and compresses them all in one go when saving, which
 * freezes the tab for many seconds on a big tree.
 */
async function embedNow(doc: PDFDocument, png: ArrayBuffer): Promise<PDFImage> {
  const image = await doc.embedPng(png);
  await image.embed();
  return image;
}

/** A person's photo as a square JPEG at print resolution, or null if it can't be read. */
async function photoJpeg(url: string, targetPx: number): Promise<ArrayBuffer | null> {
  try {
    let src = url;
    if (url.startsWith("/api/photo")) {
      const u = new URL(url, window.location.origin);
      const width = PHOTO_SIZES.find((s) => s >= targetPx) ?? PHOTO_SIZES[PHOTO_SIZES.length - 1];
      u.searchParams.set("w", String(width));
      src = `${u.pathname}${u.search}`;
    }
    const res = await fetch(src, { signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
    if (!res.ok) return null;
    const bitmap = await createImageBitmap(await res.blob());
    const side = Math.min(bitmap.width, bitmap.height);
    if (side === 0) return null;
    const size = Math.min(targetPx, side);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, size, size);
    // Same crop as the cards on the tree: the centre of the picture.
    ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
    bitmap.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.9));
    return blob ? await blob.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/** Lets one failing photo fall back to initials rather than failing the whole PDF. */
async function loadPhotos(doc: PDFDocument, urls: string[], targetPx: number, input: PosterInput) {
  const out = new Map<string, PDFImage>();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < urls.length && !input.cancelled?.()) {
      const url = urls[next++];
      const jpeg = await photoJpeg(url, targetPx);
      if (jpeg) {
        try {
          out.set(url, await doc.embedJpg(jpeg));
        } catch {
          // Unreadable image: this card shows initials.
        }
      }
      done++;
      input.onProgress?.({ stage: "photos", done, total: urls.length });
    }
  };
  await Promise.all(Array.from({ length: PHOTO_WORKERS }, worker));
  return out;
}

// ── Drawing through a view: canvas units in, page points out ─────────────────

/** Draws paths given in canvas units (the page's y-axis runs the other way; drawSvgPath handles it). */
function pen(page: PDFPage, view: View, extraScale = 1, shiftX = 0, shiftY = 0) {
  const x = view.left + shiftX * view.scale;
  const y = page.getHeight() - view.top - shiftY * view.scale;
  const scale = view.scale * extraScale;
  return {
    fill(d: string, color: string) {
      if (d) page.drawSvgPath(d, { x, y, scale, color: hex(color), borderWidth: 0 });
    },
    stroke(d: string, color: string, width: number, dash?: string, opacity = 1) {
      if (!d) return;
      page.drawSvgPath(d, {
        x,
        y,
        scale,
        borderColor: hex(color),
        borderWidth: width,
        borderOpacity: opacity,
        borderDashArray: dash ? dash.split(" ").map(Number) : undefined,
      });
    },
    art(art: VineArt) {
      art.leaves.forEach((d, i) => this.fill(d, LEAF_TONES[i]));
      this.stroke(art.veins, VEIN, VEIN_WIDTH);
      this.fill(art.stems, BARK);
    },
  };
}

/** Places an image given its box in canvas units. */
function placeImage(page: PDFPage, view: View, image: PDFImage, x: number, y: number, w: number, h: number) {
  page.drawImage(image, { x: view.left + x * view.scale, y: page.getHeight() - view.top - (y + h) * view.scale, width: w * view.scale, height: h * view.scale });
}

/** Path of a rounded rectangle, in canvas units. */
function roundedPath(x: number, y: number, w: number, h: number, c: number): string {
  return `M ${x + c} ${y} H ${x + w - c} Q ${x + w} ${y} ${x + w} ${y + c} V ${y + h - c} Q ${x + w} ${y + h} ${x + w - c} ${y + h} H ${x + c} Q ${x} ${y + h} ${x} ${y + h - c} V ${y + c} Q ${x} ${y} ${x + c} ${y} Z`;
}

/** Path of a circle, in canvas units. */
function circlePath(cx: number, cy: number, r: number): string {
  return `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`;
}

/** A round-cropped photo, centre and radius in canvas units. */
function drawRoundImage(page: PDFPage, view: View, image: PDFImage, cxU: number, cyU: number, rU: number) {
  const cx = view.left + cxU * view.scale;
  const cy = page.getHeight() - view.top - cyU * view.scale;
  const r = rU * view.scale;
  const k = r * 0.5523;
  page.pushOperators(
    pushGraphicsState(),
    moveTo(cx - r, cy),
    appendBezierCurve(cx - r, cy + k, cx - k, cy + r, cx, cy + r),
    appendBezierCurve(cx + k, cy + r, cx + r, cy + k, cx + r, cy),
    appendBezierCurve(cx + r, cy - k, cx + k, cy - r, cx, cy - r),
    appendBezierCurve(cx - k, cy - r, cx - r, cy - k, cx - r, cy),
    closePath(),
    clip(),
    endPath(),
  );
  page.drawImage(image, { x: cx - r, y: cy - r, width: r * 2, height: r * 2 });
  page.pushOperators(popGraphicsState());
}

/** Something on the poster: where it is (to skip sheets it isn't on), and how to draw it. */
type Drawable = { box: Bounds; draw: (page: PDFPage, view: View) => void };

const boxOf = (rects: Rect[], pad: number): Bounds => ({
  minX: Math.min(...rects.map((r) => r.x)) - pad,
  minY: Math.min(...rects.map((r) => r.y)) - pad,
  maxX: Math.max(...rects.map((r) => r.x + NODE_WIDTH)) + pad,
  maxY: Math.max(...rects.map((r) => r.y + NODE_HEIGHT)) + pad,
});

/** The words on one card. */
function cardLines(node: GraphNode, lang: Lang): Line[] {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const { person } = node.data;
  if (person.is_placeholder) {
    return [{ text: t("Unknown parent", "والد غير معروف"), size: 15, weight: 700, color: MUTED, wrap: true }];
  }
  const { given, family } = getNameParts(person, lang);
  const lines: Line[] = [{ text: given || t("Unnamed", "بدون اسم"), size: NAME_UNITS, weight: 700, color: INK, wrap: true }];
  if (node.data.refOf) {
    lines.push({
      text: family ? t(`Also in the ${family} branch`, `أيضًا في فرع ${family}`) : t("Also elsewhere in the tree", "موجود أيضًا في مكان آخر من الشجرة"),
      size: 12,
      weight: 500,
      color: PRIMARY,
    });
    return lines;
  }
  if (family) lines.push({ text: family, size: 14.5, weight: 500, color: INK });
  const years = lifeYears(person.birth_date, person.death_date, lang);
  if (years) lines.push({ text: years, size: 12, weight: 500, color: MUTED });
  return lines;
}

/** Vines, past-marriage lines and adoption links: drawn behind the cards. */
function vineDrawables(edges: GraphEdge[], at: Map<string, Rect>): Drawable[] {
  const out: Drawable[] = [];
  for (const e of edges) {
    const d = e.data;
    if (d?.edgeKind === "family-branch") {
      const [aId, bId] = d.partnerNodeIds ?? [null, null];
      const a = aId ? at.get(aId) : undefined;
      if (!a) continue;
      const b = (bId && at.get(bId)) || null;
      const kids = (d.childIds ?? []).filter((c) => at.has(c)).map((c) => ({ id: c, rect: at.get(c)!, width: NODE_WIDTH }));
      const vine = familyVineFromCards({ a, b, lane: d.lane ?? 0 }, kids, e.id);
      if (!vine) continue;
      out.push({ box: boxOf([a, ...(b ? [b] : []), ...kids.map((k) => k.rect)], 60 + LANE_STEP * 3), draw: (page, view) => pen(page, view).art(vine.art) });
    } else if (d?.edgeKind === "spouse") {
      const a = at.get(e.source);
      const b = at.get(e.target);
      if (!a || !b) continue;
      const status = d.status ?? "current";
      const twined = status === "current" && !d.implicit;
      const vine = coupleVine(a, b, d.lane ?? 0, e.id, twined);
      const style = d.implicit ? { stroke: EDGE_STYLES.parentChild.stroke, dash: "1 5" } : status === "divorced" ? EDGE_STYLES.coupleDivorced : EDGE_STYLES.coupleWidowed;
      out.push({
        box: boxOf([a, b], 40 + LANE_STEP * 3),
        draw: (page, view) =>
          twined
            ? pen(page, view).art(vine.art)
            : pen(page, view).stroke(vine.line, style.stroke, d.implicit ? 1.5 : 2, style.dash, status !== "current" ? GHOST_OPACITY + 0.15 : 1),
      });
    } else if (d?.edgeKind === "adopted" || d?.edgeKind === "guardian") {
      const from = at.get(e.source);
      const to = at.get(e.target);
      if (!from || !to) continue;
      const style = d.edgeKind === "adopted" ? EDGE_STYLES.adopted : EDGE_STYLES.guardian;
      const line = linkVine({ x: from.x + NODE_WIDTH / 2, y: from.y + NODE_HEIGHT }, { x: to.x + NODE_WIDTH / 2, y: to.y }, e.id);
      out.push({ box: boxOf([from, to], 20), draw: (page, view) => pen(page, view).stroke(line, style.stroke, 2, style.dash) });
    }
  }
  return out;
}

/** The title, a line of facts, and a branch reaching in from each side. */
async function titleDrawable(doc: PDFDocument, b: Bounds, plan: TilePlan, people: PersonInput[], input: PosterInput, fonts: Fonts): Promise<Drawable> {
  const { lang } = input;
  const real = people.filter((p) => !p.is_placeholder);
  const generations = countGenerations(real);
  const facts = lang === "ar"
    ? `${real.length === 1 ? "شخص واحد" : `${real.length} أشخاص`} · ${generations === 1 ? "جيل واحد" : `${generations} أجيال`} · ${input.printedOn}`
    : `${real.length} ${real.length === 1 ? "person" : "people"} · ${generations} ${generations === 1 ? "generation" : "generations"} · ${input.printedOn}`;
  const { width: w, height: h } = TITLE_UNITS;
  // Headline-sized type stays crisp at about 200 dpi, and this is the biggest picture in the file.
  const pxPerU = Math.min(3, Math.max(0.6, (plan.scale / 72) * 200));
  const image = await embedNow(
    doc,
    await textImage(
      [
        { text: lang === "ar" ? "عائلة بيغ فات" : "The Big Fat Family", size: 140, weight: 700, color: PRIMARY, display: true },
        { text: facts, size: 50, weight: 500, color: MUTED },
      ],
      w,
      h,
      pxPerU,
      fonts,
      lang,
    ),
  );
  const middle = (b.minX + b.maxX) / 2;
  const x = middle - w / 2;
  const y = b.minY + 30;

  // Branches on a coarser grid (bigger leaves), thickest at the outside.
  const grid = 2.6;
  const reach = Math.min((x - b.minX - 60) / grid, 600);
  const sprigs: { art: VineArt; shiftX: number }[] = [];
  if (reach > 120) {
    const gap = 50;
    sprigs.push({ art: sprigVine({ x: 0, y: 0 }, { x: reach, y: 0 }, "sprig-left"), shiftX: x - gap - reach * grid });
    sprigs.push({ art: sprigVine({ x: reach, y: 0 }, { x: 0, y: 0 }, "sprig-right"), shiftX: x + w + gap });
  }
  const sprigY = y + h * 0.42;
  return {
    box: { minX: b.minX, maxX: b.maxX, minY: y - 80, maxY: y + h + 80 },
    draw: (page, view) => {
      placeImage(page, view, image, x, y, w, h);
      for (const s of sprigs) pen(page, view, grid, s.shiftX, sprigY).art(s.art);
    },
  };
}

/** Plain digits and Latin letters for page numbers on the map (standard PDF font, no embedding). */
function drawCentredText(page: PDFPage, font: PDFFont, text: string, x: number, y: number, size: number, color: string) {
  page.drawText(text, { x: x - font.widthOfTextAtSize(text, size) / 2, y: y - size * 0.35, size, font, color: hex(color) });
}

export async function buildPosterPdf(input: PosterInput): Promise<PosterResult> {
  const { people, relationships, lang, paper, nameSize } = input;
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const stopIfCancelled = () => {
    if (input.cancelled?.()) throw new PosterCancelled();
  };

  const { nodes, edges } = buildGraphElements(people, relationships, lang);
  const bounds = posterBounds(nodes, edges);
  const plan = planTiles(bounds, paper, nameSize);
  const at = absolutePositions(nodes);
  const { scale } = plan;

  const doc = await PDFDocument.create();
  doc.setTitle(t("The Big Fat Family Tree", "شجرة عائلة بيغ فات"));
  doc.setCreator("Big Fat Family Tree");
  doc.setProducer("Big Fat Family Tree");
  doc.setLanguage(lang);
  const numbers = await doc.embedFont(StandardFonts.HelveticaBold);

  const linesById = new Map(nodes.map((n) => [n.id, cardLines(n, lang)]));
  const fonts = await prepareFonts([...[...linesById.values()].flat().map((l) => l.text), "The Big Fat Family", "عائلة بيغ فات"]);
  stopIfCancelled();

  // Photos first: the slowest step, and the one that can partly fail.
  const photoUrls = [...new Set(nodes.flatMap((n) => (n.data.person.photo_url && !n.data.person.is_placeholder ? [n.data.person.photo_url] : [])))];
  const photoPx = Math.min(1024, Math.max(MIN_PHOTO_PX, Math.ceil(((AVATAR_R * 2 * scale) / 72) * PRINT_DPI)));
  const photos = await loadPhotos(doc, photoUrls, photoPx, input);
  stopIfCancelled();

  // Everything on the poster is prepared once; each sheet then draws only what lands on it.
  const pxPerU = Math.min(MAX_PX_PER_UNIT, Math.max(MIN_PX_PER_UNIT, (scale / 72) * PRINT_DPI));
  const behind = vineDrawables(edges, at);
  const front: Drawable[] = [await titleDrawable(doc, bounds, plan, people, input, fonts)];

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const rect = at.get(node.id);
    if (!rect) continue;
    const { person } = node.data;
    const quiet = person.is_placeholder || !!node.data.refOf;
    const photo = person.photo_url && !person.is_placeholder ? photos.get(person.photo_url) : undefined;
    const tone = avatarTone(person.id);
    const initials = photo
      ? null
      : await embedNow(
          doc,
          await textImage(
            [{ text: person.is_placeholder ? "?" : initialsOf(person, lang), size: 22, weight: 700, color: person.is_placeholder ? MUTED : tone.fg }],
            AVATAR_R * 2,
            AVATAR_R * 2,
            pxPerU,
            fonts,
            lang,
          ),
        );
    const label = await embedNow(doc, await textImage(linesById.get(node.id) ?? [], LABEL_W, LABEL_H, pxPerU, fonts, lang));
    const cx = rect.x + NODE_WIDTH / 2;
    const cy = rect.y + AVATAR_CY;
    front.push({
      box: boxOf([rect], 2),
      draw: (page, view) => {
        page.drawSvgPath(roundedPath(rect.x, rect.y, NODE_WIDTH, NODE_HEIGHT, CARD_RADIUS), {
          x: view.left,
          y: page.getHeight() - view.top,
          scale: view.scale,
          color: rgb(1, 1, 1),
          borderColor: hex(quiet ? "#B5A6A8" : "#D9CCC7"),
          borderWidth: quiet ? 1.6 : 1.2,
          borderDashArray: quiet ? [5, 4] : undefined,
        });
        if (photo) {
          drawRoundImage(page, view, photo, cx, cy, AVATAR_R);
        } else if (initials) {
          pen(page, view).fill(circlePath(cx, cy, AVATAR_R), person.is_placeholder ? "#F3ECE8" : tone.bg);
          placeImage(page, view, initials, cx - AVATAR_R, cy - AVATAR_R, AVATAR_R * 2, AVATAR_R * 2);
        }
        placeImage(page, view, label, rect.x + (NODE_WIDTH - LABEL_W) / 2, rect.y + LABEL_TOP, LABEL_W, LABEL_H);
      },
    });
    input.onProgress?.({ stage: "cards", done: i + 1, total: nodes.length });
    await breathe();
    stopIfCancelled();
  }

  // Marriage labels: on top of everything, as on the canvas.
  for (const e of edges) {
    const d = e.data;
    if (d?.edgeKind !== "spouse") continue;
    const a = at.get(e.source);
    const b = at.get(e.target);
    if (!a || !b) continue;
    const status = d.status ?? "current";
    const text = (!d.implicit && (d.showOrder || status !== "current") ? marriageLabel(d.showOrder ? d.ordinal : null, status, lang) : "") || (status === "widowed" ? WIDOWED_GLYPH : "");
    if (!text) continue;
    const style = status === "divorced" ? EDGE_STYLES.coupleDivorced : status === "widowed" ? EDGE_STYLES.coupleWidowed : EDGE_STYLES.coupleCurrent;
    const parts = text.split(" · ");
    // Just narrower than the gap between neighbouring partners, so it never covers a card.
    const boxW = 76;
    const boxH = parts.length * 14 + 4;
    const pos = coupleLine(a, b, d.lane ?? 0).label;
    const top = pos.placement === "below" ? pos.y - 8 : pos.y - boxH + 6;
    const color = status === "widowed" ? MUTED : style.stroke;
    const image = await embedNow(doc, await textImage(parts.map((p) => ({ text: p, size: 11, weight: 700, color })), boxW, boxH, pxPerU, fonts, lang));
    front.push({
      box: { minX: pos.x - boxW / 2, maxX: pos.x + boxW / 2, minY: top, maxY: top + boxH },
      draw: (page, view) => {
        pen(page, view).fill(roundedPath(pos.x - boxW / 2, top, boxW, boxH, 5), "#FFFFFF");
        placeImage(page, view, image, pos.x - boxW / 2, top, boxW, boxH);
      },
    });
  }
  stopIfCancelled();

  const drawPoster = (page: PDFPage, view: View) => {
    for (const item of behind) if (isVisible(view, item.box)) item.draw(page, view);
    for (const item of front) if (isVisible(view, item.box)) item.draw(page, view);
  };

  const { pageWidth: pw, pageHeight: ph, columns, rows } = plan;
  const pageNumber = (c: number, r: number) => (plan.tiles > 1 ? 2 : 1) + r * columns + c;
  const total = plan.pages;

  // ── Map page: the whole tree, which sheet goes where, and how to join them ──
  if (plan.tiles > 1) {
    const page = doc.addPage([pw, ph]);
    const m = PAGE_MARGIN;
    const textW = Math.min(pw - 2 * m, 640);
    const textH = 120;
    const [mmW, mmH] = plan.posterMm;
    const size = `${(mmW / 1000).toFixed(1)} × ${(mmH / 1000).toFixed(1)} ${t("m", "م")}`;
    const steps: Line[] = [
      { text: t("How to put your family tree together", "كيف تجمع شجرة عائلتك"), size: 22, weight: 700, color: PRIMARY, display: true, align: "start" },
      {
        text: t(
          `${plan.tiles} pages: ${columns} across and ${rows} down. Joined, the poster is about ${size}.`,
          `${plan.tiles} صفحة: ${columns} بالعرض و${rows} بالطول. عند تجميعها يصبح الملصق نحو ${size}.`,
        ),
        size: 12,
        weight: 600,
        color: INK,
        align: "start",
      },
      { text: t(`1. Print every page on ${paper} paper at “Actual size” (100%).`, `1. اطبع كل الصفحات على ورق ${paper} بخيار «الحجم الفعلي» (100%).`), size: 11, weight: 500, color: INK, align: "start" },
      { text: t("2. Lay them out like the map below. Each page's number is printed at its foot.", "2. رتّبها كما في الخريطة أدناه. رقم كل صفحة مطبوع في أسفلها."), size: 11, weight: 500, color: INK, align: "start" },
      { text: t("3. Cut along the dashed lines on each page's left and top edges.", "3. قصّ على الخط المتقطع في الحافتين اليسرى والعليا من كل صفحة."), size: 11, weight: 500, color: INK, align: "start" },
      {
        text: t(
          "4. Lay each page over the page to its left and the page above it, cut edges on the small marks, so the vines line up. Then tape.",
          "4. ضع كل صفحة فوق الصفحة التي على يسارها والصفحة التي فوقها، والحواف المقصوصة على العلامات الصغيرة، حتى تتصل الأغصان، ثم ثبّتها بشريط لاصق.",
        ),
        size: 11,
        weight: 500,
        color: INK,
        align: "start",
      },
    ];
    const instructions = await embedNow(doc, await textImage(steps, textW, textH, 3, fonts, lang));
    page.drawImage(instructions, { x: lang === "ar" ? pw - m - textW : m, y: ph - m - textH, width: textW, height: textH });

    const box = { x: m, y: m + textH + 12, width: pw - 2 * m, height: ph - 2 * m - textH - 12 };
    // Fit the joined sheets, not just the tree: the outer sheets' outlines include their share of the margin.
    const joinedW = columns * (plan.contentWidth - PAGE_OVERLAP) + PAGE_OVERLAP;
    const joinedH = rows * (plan.contentHeight - PAGE_OVERLAP) + PAGE_OVERLAP;
    const sheetsMinX = bounds.minX - plan.offsetX / scale;
    const sheetsMinY = bounds.minY - plan.offsetY / scale;
    const view = mapView({ minX: sheetsMinX, minY: sheetsMinY, maxX: sheetsMinX + joinedW / scale, maxY: sheetsMinY + joinedH / scale }, box);
    drawPoster(page, view);
    // Each sheet's slice, numbered as it is printed.
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const v = tileView(plan, c, r).visible!;
        const x0 = view.left + v.minX * view.scale;
        const y0 = ph - view.top - v.maxY * view.scale;
        const w = (v.maxX - v.minX) * view.scale;
        const h = (v.maxY - v.minY) * view.scale;
        page.drawRectangle({ x: x0, y: y0, width: w, height: h, borderColor: hex(PRIMARY), borderWidth: 0.8, borderOpacity: 0.85 });
        const n = String(pageNumber(c, r));
        const fontSize = Math.max(6, Math.min(18, h * 0.35, (w * 0.6) / Math.max(1, n.length)));
        page.drawCircle({ x: x0 + w / 2, y: y0 + h / 2, size: fontSize * 0.85, color: rgb(1, 1, 1), opacity: 0.9 });
        drawCentredText(page, numbers, n, x0 + w / 2, y0 + h / 2, fontSize, PRIMARY);
      }
    }
    drawCentredText(page, numbers, `1 / ${total}`, pw / 2, m / 2, 8, MUTED);
  }

  // ── The sheets ──
  let done = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const page = doc.addPage([pw, ph]);
      const view = tileView(plan, c, r);
      const m = PAGE_MARGIN;
      // Keep the poster inside the margins: that white border is where the joins and labels go.
      page.pushOperators(pushGraphicsState(), rectangle(m, m, plan.contentWidth, plan.contentHeight), clip(), endPath());
      drawPoster(page, view);
      page.pushOperators(popGraphicsState());

      if (plan.tiles > 1) {
        const dash = { thickness: 0.7, color: hex(CUT), dashArray: [5, 3] };
        // Cut lines: on the edges that go over the previous page.
        if (c > 0) page.drawLine({ start: { x: m, y: 0 }, end: { x: m, y: ph }, ...dash });
        if (r > 0) page.drawLine({ start: { x: 0, y: ph - m }, end: { x: pw, y: ph - m }, ...dash });
        // Small marks showing where the next page's cut edge goes.
        const mark = { thickness: 1, color: hex(PRIMARY) };
        if (c < columns - 1) {
          const x = m + plan.contentWidth - PAGE_OVERLAP;
          page.drawLine({ start: { x, y: ph - m + 2 }, end: { x, y: ph - m + 9 }, ...mark });
          page.drawLine({ start: { x, y: m - 2 }, end: { x, y: m - 9 }, ...mark });
        }
        if (r < rows - 1) {
          const y = ph - (m + plan.contentHeight - PAGE_OVERLAP);
          page.drawLine({ start: { x: m - 2, y }, end: { x: m - 9, y }, ...mark });
          page.drawLine({ start: { x: pw - m + 2, y }, end: { x: pw - m + 9, y }, ...mark });
          // Once this page's left margin is cut off and the next page covers its right one,
          // these marks, just inside the left edge, are the ones still showing.
          if (c > 0) page.drawLine({ start: { x: m + 2, y }, end: { x: m + 9, y }, ...mark });
        }
        const footer = t(
          `Page ${pageNumber(c, r)} of ${total} · row ${r + 1}, column ${c + 1}`,
          `صفحة ${pageNumber(c, r)} من ${total} · الصف ${r + 1}، العمود ${c + 1}`,
        );
        const footW = 300;
        const footH = 12;
        const img = await embedNow(doc, await textImage([{ text: footer, size: 8, weight: 600, color: MUTED }], footW, footH, 4, fonts, lang));
        page.drawImage(img, { x: (pw - footW) / 2, y: (m - footH) / 2, width: footW, height: footH });
      }

      done++;
      input.onProgress?.({ stage: "pages", done, total: plan.tiles });
      await breathe();
      stopIfCancelled();
    }
  }

  input.onProgress?.({ stage: "saving", done: 0, total: 1 });
  await breathe();
  const bytes = await doc.save();
  // The reader may have closed the dialog while it saved: then nothing should download.
  stopIfCancelled();
  return { bytes, missingPhotos: photoUrls.filter((u) => !photos.has(u)).length, pages: total };
}
