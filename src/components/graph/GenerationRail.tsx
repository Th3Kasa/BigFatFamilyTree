"use client";

import { useId, useSyncExternalStore } from "react";
import { useStore } from "@xyflow/react";
import { ChevronDown, ChevronRight, ChevronLeft, ChevronUp, Layers } from "lucide-react";
import { cn } from "@/lib/utils";
import { ROW_HEIGHT } from "@/lib/graph/layout";
import { createLocalSetting } from "@/lib/client/local-setting";
import { DESKTOP_QUERY, useMediaQuery } from "@/lib/client/use-media-query";
import type { GenerationRow } from "@/lib/graph/generations";

const arabicDigits = (n: number) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);

/** Top of the rail's own "Generations" button, below the view toggle. */
const HEADER_TOP = 68;
const CHIP_H = 44;
/** Space kept clear at the top (view toggle and the "Generations" button) and bottom (zoom controls). */
const TOP_CLEAR = HEADER_TOP + CHIP_H + 8;
const BOTTOM_CLEAR = 76;

/** "1": the whole rail is folded into its "Generations" button; "0": open. Unset: folded on phones, open on computers. */
export const railHiddenSetting = createLocalSetting("bft.tree.railHidden");
const noStoredValue = () => null;

const chipBase =
  "pointer-events-auto inline-flex h-11 items-center gap-1 whitespace-nowrap rounded-full border bg-[var(--card)] pe-3 ps-2 text-[13px] font-semibold shadow-[var(--shadow-floating)] transition-colors hover:bg-[var(--muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]";

/**
 * Generation buttons down the left edge of the full tree. Each one minimises
 * or restores its row. Zoomed in, a button sits level with its row; zoomed
 * out (rows closer than a button), they stack in a list instead. The
 * "Generations" button above them folds the whole rail away (remembered on
 * this device; folded by default on phones, where room is short).
 */
export function GenerationRail({ rows, lang, onToggle }: { rows: GenerationRow[]; lang: "ar" | "en"; onToggle: (index: number) => void }) {
  const [, ty, zoom] = useStore((s) => s.transform);
  const height = useStore((s) => s.height);
  const desktop = useMediaQuery(DESKTOP_QUERY, true);
  const stored = useSyncExternalStore(railHiddenSetting.subscribe, railHiddenSetting.snapshot, noStoredValue);
  const listId = useId();
  if (rows.length < 2) return null;
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const hidden = stored == null ? !desktop : stored === "1";
  const aligned = ROW_HEIGHT * zoom >= CHIP_H + 8;

  const header = (
    <button
      type="button"
      onClick={() => railHiddenSetting.write(hidden ? "0" : "1")}
      aria-expanded={!hidden}
      aria-controls={hidden ? undefined : listId}
      title={hidden ? t("Show the generation buttons", "إظهار أزرار الأجيال") : t("Hide the generation buttons", "إخفاء أزرار الأجيال")}
      style={{ position: "absolute", top: HEADER_TOP, insetInlineStart: 0 }}
      className={cn(chipBase, "border-[var(--border-strong)] text-[var(--foreground)]")}
    >
      {hidden ? <Layers aria-hidden className="h-4 w-4" /> : <ChevronUp aria-hidden className="h-4 w-4" />}
      {t("Generations", "الأجيال")}
    </button>
  );

  const chip = (r: GenerationRow, style?: React.CSSProperties) => {
    const n = r.index + 1;
    const name = lang === "ar" ? `الجيل ${arabicDigits(n)}` : `Gen ${n}`;
    const Closed = lang === "ar" ? ChevronLeft : ChevronRight;
    return (
      <button
        key={r.index}
        type="button"
        data-generation={r.index}
        onClick={() => onToggle(r.index)}
        aria-expanded={!r.collapsed}
        aria-label={
          r.collapsed
            ? t(`Show generation ${n} (${r.count} people)`, `إظهار الجيل ${arabicDigits(n)} (${arabicDigits(r.count)} أشخاص)`)
            : t(`Minimise generation ${n} (${r.count} people)`, `تصغير الجيل ${arabicDigits(n)} (${arabicDigits(r.count)} أشخاص)`)
        }
        style={style}
        className={cn(
          chipBase,
          r.collapsed ? "border-dashed border-[var(--border-strong)] text-[var(--muted-foreground)]" : "border-[var(--border-strong)] text-[var(--foreground)]",
        )}
      >
        {r.collapsed ? <Closed aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}
        <span aria-hidden>
          {name}
          {r.collapsed && <span className="font-normal">{t(` · ${r.count} hidden`, ` · ${arabicDigits(r.count)} مخفيون`)}</span>}
        </span>
      </button>
    );
  };

  let list: React.ReactNode = null;
  if (!hidden && !aligned) {
    list = (
      <div id={listId} className="absolute start-0 flex max-h-[calc(100%-202px)] flex-col items-start gap-1.5 overflow-y-auto" style={{ top: TOP_CLEAR }}>
        {rows.map((r) => chip(r))}
      </div>
    );
  } else if (!hidden) {
    list = (
      <div id={listId}>
        {rows.map((r) => {
          const top = ty + r.centerY * zoom - CHIP_H / 2;
          if (top < TOP_CLEAR || top > height - BOTTOM_CLEAR - CHIP_H) return null;
          return chip(r, { position: "absolute", top, insetInlineStart: 0 });
        })}
      </div>
    );
  }

  return (
    <nav aria-label={t("Generations", "الأجيال")} className="pointer-events-none absolute inset-y-0 start-3 z-20 md:start-4">
      {header}
      {list}
    </nav>
  );
}
