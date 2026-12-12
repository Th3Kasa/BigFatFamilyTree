/**
 * Builds the printable family tree: one sheet, ready to frame. The layout comes
 * from poster-compose (the tree folded into numbered family panels that fill
 * the paper); this draws it. Lines, leaves, cards and panels stay vector, so
 * they are sharp at any size. Photos are embedded at print resolution. Words
 * are drawn by the browser's own text engine and embedded at high resolution,
 * which is what makes Arabic join correctly and lets any script print in the
 * site's fonts. Load this module on demand: it pulls in the PDF library.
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
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import { EDGE_STYLES, GHOST_OPACITY, WIDOWED_GLYPH } from "@/lib/graph/edge-styles";
import { marriageLabel } from "@/lib/graph/family-view";
import { coupleLine, type Rect } from "@/lib/graph/geometry";
import { NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
import type { GraphEdge, GraphNode, PersonInput } from "@/lib/graph/transform";
import { BARK, LEAF_TONES, VEIN, VEIN_WIDTH, coupleVine, familyVineFromCards, linkVine, sprigVine, type VineArt } from "@/lib/graph/vines";
import { countGenerations } from "@/lib/people/stats";
import { avatarTone, initialsOf, lifeYears } from "@/lib/people/display";
import { PHOTO_SIZES } from "@/lib/storage/sign";
import { getNameParts } from "@/lib/utils";
import { PANEL_HEADING, PANEL_PAD, PRINT_NAME_UNITS, type Composition, type PlacedBlock } from "./poster-compose";
import { absolutePositions, type View } from "./poster-layout";

type Lang = "ar" | "en";
type Fonts = { sans: string; display: string };

export type PosterProgress = { stage: "photos" | "cards" | "saving"; done: number; total: number };

export type PosterInput = {
  composition: Composition;
  /** Everyone on the poster as stored (the composition's cards drop links that leave their panel), for the facts line. */
  people: PersonInput[];
  lang: Lang;
  /** "The Haddad Family", or "The family of Karim and Huda" for one branch. */
  title: string;
  /** Family name most people share: their cards leave it out. */
  familyName: string | null;
  /** Today's date, already worded for the reader. */
  printedOn: string;
  onProgress?: (p: PosterProgress) => void;
  /** Stop early (the reader closed the dialog). */
  cancelled?: () => boolean;
};

export type PosterResult = { bytes: Uint8Array; missingPhotos: number };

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
const CARD_EDGE = "#D9CCC7";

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

/** How wide a line of text is, in the same units as its size. */
function textWidth(text: string, size: number, weight: number, family: string): number {
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return text.length * size * 0.55;
  ctx.font = `${weight} 100px ${family}`;
  return (ctx.measureText(text).width / 100) * size;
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
    fill(d: string, color: string, opacity = 1) {
      if (d) page.drawSvgPath(d, { x, y, scale, color: hex(color), opacity, borderWidth: 0 });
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

/** The page itself as a view: one unit is one point, from the top-left. */
const PAGE_VIEW: View = { left: 0, top: 0, scale: 1 };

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

/** Digits and Latin letters in a standard PDF font (no embedding), centred on a point given in page points from the top-left. */
function drawCentredText(page: PDFPage, font: PDFFont, text: string, x: number, yFromTop: number, size: number, color: string) {
  page.drawText(text, { x: x - font.widthOfTextAtSize(text, size) / 2, y: page.getHeight() - yFromTop - size * 0.35, size, font, color: hex(color) });
}

/** A filled circle with a number in it: the family badges. Centre and radius in page points from the top-left. */
function drawBadge(page: PDFPage, font: PDFFont, n: number, cx: number, cy: number, r: number, ink: string) {
  page.drawCircle({ x: cx, y: page.getHeight() - cy, size: r, color: hex(ink), borderColor: rgb(1, 1, 1), borderWidth: Math.max(0.6, r * 0.12) });
  const text = String(n);
  drawCentredText(page, font, text, cx, cy, r * (text.length > 2 ? 0.85 : text.length > 1 ? 1.0 : 1.2), "#FFFFFF");
}

// ── What goes on the poster ──────────────────────────────────────────────────

type CardContext = {
  lang: Lang;
  familyName: string | null;
  /** Where each person's own card is: a family number, or null for the top of the tree. */
  homeOf: Map<string, number | null>;
};

/** The words on one card. */
function cardLines(node: GraphNode, placed: PlacedBlock, ctx: CardContext): Line[] {
  const { lang } = ctx;
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const { person } = node.data;
  if (person.is_placeholder) {
    return [{ text: t("Unknown parent", "والد غير معروف"), size: 18, weight: 700, color: MUTED, wrap: true }];
  }
  const { given, family } = getNameParts(person, lang);
  const showFamily = !!family && family.trim() !== (ctx.familyName ?? "").trim();
  // A family line takes room: the given name shrinks a little to make it.
  const nameSize = showFamily ? PRINT_NAME_UNITS * 0.86 : PRINT_NAME_UNITS;
  const lines: Line[] = [{ text: given || t("Unnamed", "بدون اسم"), size: nameSize, weight: 700, color: INK, wrap: true }];
  if (showFamily) lines.push({ text: family, size: 14.5, weight: 500, color: INK });

  if (node.data.refOf) {
    const home = ctx.homeOf.get(person.id);
    const accent = home != null ? (placed.tone?.ink ?? PRIMARY) : PRIMARY;
    lines.push({
      text: home != null ? t(`Also in family ${home}`, `أيضًا في العائلة ${home}`) : t("Also at the top of the tree", "أيضًا في أعلى الشجرة"),
      size: 13,
      weight: 600,
      color: accent,
    });
    return lines;
  }
  const years = lifeYears(person.birth_date, person.death_date, lang);
  if (years) lines.push({ text: years, size: 13, weight: 500, color: MUTED });
  const next = placed.seeFamily.get(node.id);
  if (next != null) lines.push({ text: t(`Their family: ${next}`, `${person.gender === "f" ? "عائلتها" : "عائلته"}: ${next}`), size: 13, weight: 700, color: PRIMARY });
  return lines;
}

type Drawable = (page: PDFPage) => void;

/** Vines, past-marriage lines and adoption links of one block: drawn behind its cards. */
function vineDrawables(edges: GraphEdge[], at: Map<string, Rect>, view: View): Drawable[] {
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
      if (vine) out.push((page) => pen(page, view).art(vine.art));
    } else if (d?.edgeKind === "spouse") {
      const a = at.get(e.source);
      const b = at.get(e.target);
      if (!a || !b) continue;
      const status = d.status ?? "current";
      const twined = status === "current" && !d.implicit;
      const vine = coupleVine(a, b, d.lane ?? 0, e.id, twined);
      const style = d.implicit ? { stroke: EDGE_STYLES.parentChild.stroke, dash: "1 5" } : status === "divorced" ? EDGE_STYLES.coupleDivorced : EDGE_STYLES.coupleWidowed;
      out.push((page) =>
        twined
          ? pen(page, view).art(vine.art)
          : pen(page, view).stroke(vine.line, style.stroke, d.implicit ? 1.5 : 2, style.dash, status !== "current" ? GHOST_OPACITY + 0.15 : 1),
      );
    } else if (d?.edgeKind === "adopted" || d?.edgeKind === "guardian") {
      const from = at.get(e.source);
      const to = at.get(e.target);
      if (!from || !to) continue;
      const style = d.edgeKind === "adopted" ? EDGE_STYLES.adopted : EDGE_STYLES.guardian;
      const line = linkVine({ x: from.x + NODE_WIDTH / 2, y: from.y + NODE_HEIGHT }, { x: to.x + NODE_WIDTH / 2, y: to.y }, e.id);
      out.push((page) => pen(page, view).stroke(line, style.stroke, 2, style.dash));
    }
  }
  return out;
}

/** "312 people · 6 generations · 16 November 2026". */
function factsLine(people: PersonInput[], printedOn: string, lang: Lang): string {
  const real = people.filter((p) => !p.is_placeholder);
  const generations = countGenerations(real);
  return lang === "ar"
    ? `${real.length === 1 ? "شخص واحد" : `${real.length} أشخاص`} · ${generations === 1 ? "جيل واحد" : `${generations} أجيال`} · ${printedOn}`
    : `${real.length} ${real.length === 1 ? "person" : "people"} · ${generations} ${generations === 1 ? "generation" : "generations"} · ${printedOn}`;
}

export async function buildPosterPdf(input: PosterInput): Promise<PosterResult> {
  const { composition: c, lang } = input;
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const stopIfCancelled = () => {
    if (input.cancelled?.()) throw new PosterCancelled();
  };

  const doc = await PDFDocument.create();
  doc.setTitle(input.title);
  doc.setCreator("Big Fat Family Tree");
  doc.setProducer("Big Fat Family Tree");
  doc.setLanguage(lang);
  const digits = await doc.embedFont(StandardFonts.HelveticaBold);

  const homeOf = new Map<string, number | null>();
  for (const p of c.blocks) for (const id of p.block.members) homeOf.set(id, p.number);
  const cardCtx: CardContext = { lang, familyName: input.familyName, homeOf };
  const facts = factsLine(input.people, input.printedOn, lang);

  const labelsOf = new Map<PlacedBlock, Map<string, Line[]>>();
  for (const p of c.blocks) labelsOf.set(p, new Map(p.block.nodes.map((n) => [n.id, cardLines(n, p, cardCtx)])));
  const headingOf = (p: PlacedBlock) =>
    p.block.kind === "others"
      ? t("More of the family", "المزيد من العائلة")
      : (() => {
          const names = p.block.heads;
          const joined = names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} ${t("and", "و")} ${names[names.length - 1]}`;
          return t(`The family of ${joined}`, `عائلة ${joined}`);
        })();
  const fonts = await prepareFonts([
    ...[...labelsOf.values()].flatMap((m) => [...m.values()].flat().map((l) => l.text)),
    ...c.blocks.map(headingOf),
    input.title,
    facts,
  ]);
  stopIfCancelled();

  const { scale } = c;
  // Photos first: the slowest step, and the one that can partly fail.
  const photoUrls = [...new Set(c.blocks.flatMap((p) => p.block.nodes.flatMap((n) => (n.data.person.photo_url && !n.data.person.is_placeholder ? [n.data.person.photo_url] : []))))];
  const photoPx = Math.min(1024, Math.max(MIN_PHOTO_PX, Math.ceil(((AVATAR_R * 2 * scale) / 72) * PRINT_DPI)));
  const photos = await loadPhotos(doc, photoUrls, photoPx, input);
  stopIfCancelled();

  const page = doc.addPage([c.pageWidth, c.pageHeight]);
  const ph = c.pageHeight;
  const pxPerU = Math.min(MAX_PX_PER_UNIT, Math.max(MIN_PX_PER_UNIT, (scale / 72) * PRINT_DPI));
  // Text drawn straight in page points: 4 px per point is about 290 dpi.
  const pagePx = 4;

  // ── Frame: a double rule inside the white edge ──
  const f = c.frame;
  page.drawRectangle({ x: f.x, y: ph - f.y - f.height, width: f.width, height: f.height, borderColor: hex(PRIMARY), borderWidth: Math.max(1, Math.min(f.width, f.height) * 0.0012) });
  const inset = Math.min(f.width, f.height) * 0.006;
  page.drawRectangle({ x: f.x + inset, y: ph - f.y - f.height + inset, width: f.width - 2 * inset, height: f.height - 2 * inset, borderColor: hex(PRIMARY), borderWidth: 0.5, borderOpacity: 0.7 });

  // ── Title, facts and a branch reaching in from each side ──
  {
    const box = c.title;
    const titleSize = box.height * 0.55;
    const factsSize = box.height * 0.17;
    const titleW = Math.min(box.width * 0.7, Math.max(textWidth(input.title, titleSize, 700, fonts.display), textWidth(facts, factsSize, 500, fonts.sans)) * 1.08);
    const tx = box.x + (box.width - titleW) / 2;
    const image = await embedNow(
      doc,
      await textImage(
        [
          { text: input.title, size: titleSize, weight: 700, color: PRIMARY, display: true },
          { text: facts, size: factsSize, weight: 500, color: MUTED },
        ],
        titleW,
        box.height,
        pagePx,
        fonts,
        lang,
      ),
    );
    placeImage(page, PAGE_VIEW, image, tx, box.y, titleW, box.height);
    // Sprigs are drawn on a 2.6× grid (bigger leaves) and reach towards the title.
    const grid = Math.max(0.6, box.height / 150);
    const gap = box.height * 0.25;
    const reach = Math.min((tx - box.x - gap) / grid, 520);
    if (reach > 80) {
      const y = box.y + box.height * 0.36;
      pen(page, PAGE_VIEW, grid, tx - gap - reach * grid, y).art(sprigVine({ x: 0, y: 0 }, { x: reach, y: 0 }, "sprig-left"));
      pen(page, PAGE_VIEW, grid, tx + titleW + gap, y).art(sprigVine({ x: reach, y: 0 }, { x: 0, y: 0 }, "sprig-right"));
    }
  }

  // ── Family panels: tint, heading and number ──
  for (const p of c.blocks) {
    if (p.block.kind === "crown" || !p.tone) continue;
    const r = Math.min(24 * scale, p.width * 0.04);
    pen(page, PAGE_VIEW).fill(roundedPath(p.x, p.y, p.width, p.height, r), p.tone.tint);
    pen(page, PAGE_VIEW).stroke(roundedPath(p.x, p.y, p.width, p.height, r), p.tone.ink, Math.max(0.5, 1.4 * scale), undefined, 0.55);
    const headH = PANEL_HEADING * scale * 0.8;
    const headTop = p.y + PANEL_PAD * scale * 0.6;
    const badgeR = headH * 0.42;
    const textSize = headH * 0.5;
    const heading = headingOf(p);
    const padX = PANEL_PAD * scale;
    const textW = Math.max(1, Math.min(p.width - 2 * padX - 2.6 * badgeR, textWidth(heading, textSize, 700, fonts.display) * 1.06));
    const groupW = 2 * badgeR + badgeR * 0.6 + textW;
    const gx = p.x + (p.width - groupW) / 2;
    const rtl = lang === "ar";
    const badgeX = rtl ? gx + groupW - badgeR : gx + badgeR;
    const textX = rtl ? gx : gx + 2 * badgeR + badgeR * 0.6;
    const img = await embedNow(doc, await textImage([{ text: heading, size: textSize, weight: 700, color: p.tone.ink, display: true }], textW, headH, pagePx, fonts, lang));
    placeImage(page, PAGE_VIEW, img, textX, headTop, textW, headH);
    drawBadge(page, digits, p.number!, badgeX, headTop + headH / 2, badgeR, p.tone.ink);
  }
  stopIfCancelled();

  // ── Each block's tree: vines behind, then cards, then marriage labels ──
  const totalCards = c.blocks.reduce((s, p) => s + p.block.nodes.length, 0);
  let doneCards = 0;
  for (const p of c.blocks) {
    const view: View = { left: p.left, top: p.top, scale };
    const at = absolutePositions(p.block.nodes);
    for (const draw of vineDrawables(p.block.edges, at, view)) draw(page);
    const labels = labelsOf.get(p)!;
    const ring = p.tone?.ink ?? BARK;

    for (const node of p.block.nodes) {
      const rect = at.get(node.id);
      if (!rect) continue;
      const { person } = node.data;
      const copy = person.is_placeholder || !!node.data.refOf;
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
      const label = await embedNow(doc, await textImage(labels.get(node.id) ?? [], LABEL_W, LABEL_H, pxPerU, fonts, lang));
      const cx = rect.x + NODE_WIDTH / 2;
      const cy = rect.y + AVATAR_CY;
      page.drawSvgPath(roundedPath(rect.x, rect.y, NODE_WIDTH, NODE_HEIGHT, CARD_RADIUS), {
        x: view.left,
        y: ph - view.top,
        scale,
        color: rgb(1, 1, 1),
        borderColor: hex(copy ? "#B5A6A8" : CARD_EDGE),
        borderWidth: copy ? 1.6 : 1.1,
        borderDashArray: copy ? [5, 4] : undefined,
      });
      if (photo) drawRoundImage(page, view, photo, cx, cy, AVATAR_R);
      else if (initials) {
        pen(page, view).fill(circlePath(cx, cy, AVATAR_R), person.is_placeholder ? "#F3ECE8" : tone.bg);
        placeImage(page, view, initials, cx - AVATAR_R, cy - AVATAR_R, AVATAR_R * 2, AVATAR_R * 2);
      }
      if (!copy) pen(page, view).stroke(circlePath(cx, cy, AVATAR_R + 1.5), ring, 2.2);
      placeImage(page, view, label, rect.x + (NODE_WIDTH - LABEL_W) / 2, rect.y + LABEL_TOP, LABEL_W, LABEL_H);
      // The number of the panel this person's family continues in, on the card's top corner.
      const next = p.seeFamily.get(node.id);
      if (next != null) {
        const target = c.blocks.find((b) => b.number === next);
        const badgeR = 15 * scale;
        const corner = lang === "ar" ? rect.x + 14 : rect.x + NODE_WIDTH - 14;
        drawBadge(page, digits, next, view.left + corner * scale, view.top + (rect.y + 14) * scale, badgeR, target?.tone?.ink ?? PRIMARY);
      }
      doneCards++;
      input.onProgress?.({ stage: "cards", done: doneCards, total: totalCards });
      if (doneCards % 8 === 0) {
        await breathe();
        stopIfCancelled();
      }
    }

    // Marriage labels: on top of everything, as on the canvas.
    for (const e of p.block.edges) {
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
      const image = await embedNow(doc, await textImage(parts.map((part) => ({ text: part, size: 11, weight: 700, color })), boxW, boxH, pxPerU, fonts, lang));
      pen(page, view).fill(roundedPath(pos.x - boxW / 2, top, boxW, boxH, 5), "#FFFFFF");
      placeImage(page, view, image, pos.x - boxW / 2, top, boxW, boxH);
    }
    stopIfCancelled();
  }

  // ── Footer: what the lines mean (only the ones on this poster), and where it came from ──
  {
    const box = c.footer;
    const allEdges = c.blocks.flatMap((p) => p.block.edges.map((e) => e.data));
    const has = (pred: (d: NonNullable<GraphEdge["data"]>) => boolean) => allEdges.some((d) => !!d && pred(d));
    const items: { label: string; draw: (x: number, y: number, w: number) => void }[] = [];
    const sample = (color: string, dash?: string, width = 1.6) => (x: number, y: number, w: number) =>
      page.drawLine({ start: { x, y: ph - y }, end: { x: x + w, y: ph - y }, thickness: width, color: hex(color), dashArray: dash ? dash.split(" ").map(Number) : undefined });
    items.push({ label: t("Married", "متزوجان"), draw: sample(EDGE_STYLES.coupleCurrent.stroke, undefined, 2.2) });
    if (has((d) => d.edgeKind === "spouse" && d.status === "divorced")) items.push({ label: t("Divorced", "مطلّقان"), draw: sample(EDGE_STYLES.coupleDivorced.stroke, EDGE_STYLES.coupleDivorced.dash) });
    if (has((d) => d.edgeKind === "spouse" && d.status === "widowed")) items.push({ label: t("Widowed", "ترمّل"), draw: sample(EDGE_STYLES.coupleWidowed.stroke, EDGE_STYLES.coupleWidowed.dash) });
    if (has((d) => d.edgeKind === "adopted")) items.push({ label: t("Adopted by", "متبنّى من"), draw: sample(EDGE_STYLES.adopted.stroke, EDGE_STYLES.adopted.dash) });
    if (has((d) => d.edgeKind === "guardian")) items.push({ label: t("Raised by", "تربّى على يد"), draw: sample(EDGE_STYLES.guardian.stroke, EDGE_STYLES.guardian.dash) });
    if (c.blocks.some((p) => p.seeFamily.size > 0)) {
      items.push({
        label: t("Their family continues in that numbered panel", "تكمل عائلته في اللوحة التي تحمل الرقم"),
        draw: (x, y, w) => drawBadge(page, digits, 1, x + w / 2, y, box.height * 0.28, PRIMARY),
      });
    }

    const size = box.height * 0.42;
    const sampleW = box.height * 1.1;
    const gap = box.height * 0.35;
    const spacer = box.height * 1.1;
    const cy = box.y + box.height / 2;
    const colophon = t(`Made with Big Fat Family Tree · ${input.printedOn}`, `صُنعت بواسطة Big Fat Family Tree · ${input.printedOn}`);
    const colophonW = textWidth(colophon, size, 500, fonts.sans) * 1.06;
    const colImg = await embedNow(doc, await textImage([{ text: colophon, size, weight: 500, color: MUTED }], colophonW, box.height, pagePx, fonts, lang));
    const rtl = lang === "ar";
    placeImage(page, PAGE_VIEW, colImg, rtl ? box.x : box.x + box.width - colophonW, box.y, colophonW, box.height);

    let cursor = rtl ? box.x + box.width : box.x;
    const room = box.width - colophonW - spacer;
    let used = 0;
    for (const item of items) {
      const w = textWidth(item.label, size, 600, fonts.sans) * 1.06;
      const span = sampleW + gap + w;
      if (used + span > room) break;
      const img = await embedNow(doc, await textImage([{ text: item.label, size, weight: 600, color: INK }], w, box.height, pagePx, fonts, lang));
      if (rtl) {
        item.draw(cursor - sampleW, cy, sampleW);
        placeImage(page, PAGE_VIEW, img, cursor - sampleW - gap - w, box.y, w, box.height);
        cursor -= span + spacer;
      } else {
        item.draw(cursor, cy, sampleW);
        placeImage(page, PAGE_VIEW, img, cursor + sampleW + gap, box.y, w, box.height);
        cursor += span + spacer;
      }
      used += span + spacer;
    }
  }

  input.onProgress?.({ stage: "saving", done: 0, total: 1 });
  await breathe();
  const bytes = await doc.save();
  // The reader may have closed the dialog while it saved: then nothing should download.
  stopIfCancelled();
  return { bytes, missingPhotos: photoUrls.filter((u) => !photos.has(u)).length };
}
