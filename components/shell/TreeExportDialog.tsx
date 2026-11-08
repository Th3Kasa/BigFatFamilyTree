"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { FileDown, Loader2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { buildGraphElements, type PersonInput, type RelationshipInput } from "@/lib/graph/transform";
import { NAME_SIZE_IDS, PAPER_IDS, planTiles, posterBounds, type NameSize, type PaperId } from "@/lib/print/poster-layout";
import type { PosterProgress } from "@/lib/print/poster-pdf";
import type { TreeExportData } from "@/lib/actions/tree-export";
import { cn } from "@/lib/utils";

type Lang = "ar" | "en";

type Props = {
  lang: Lang;
  onClose: () => void;
  load: () => Promise<TreeExportData>;
  /** Where keyboard focus goes back to when this closes. */
  returnFocusTo?: RefObject<HTMLElement | null>;
};

type Tree = { people: PersonInput[]; relationships: RelationshipInput[] };
type LoadState = { kind: "loading" } | { kind: "error"; reason: "not-linked" | "failed" } | { kind: "ready"; tree: Tree };

const NAME_CHOICES: Record<NameSize, { en: string; ar: string; hintEn: string; hintAr: string }> = {
  large: { en: "Large names", ar: "أسماء كبيرة", hintEn: "Easy to read from a step back", hintAr: "سهلة القراءة من خطوة إلى الوراء" },
  medium: { en: "Medium names", ar: "أسماء متوسطة", hintEn: "Easy to read up close", hintAr: "سهلة القراءة عن قرب" },
  small: { en: "Small names", ar: "أسماء صغيرة", hintEn: "Fewest pages to print", hintAr: "أقل عدد من الصفحات" },
};

/** Past this, it's worth nudging towards bigger paper or smaller names. */
const MANY_PAGES = 40;
function saveFile(bytes: Uint8Array, filename: string) {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Long enough for a slow phone to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Picks a name size and a paper size (saying how many pages that makes), then builds and saves the PDF. */
export function TreeExportDialog({ lang, onClose, load, returnFocusTo }: Props) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [paper, setPaper] = useState<PaperId>("A3");
  const [nameSize, setNameSize] = useState<NameSize>("medium");
  const [progress, setProgress] = useState<PosterProgress | "starting" | null>(null);
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);

  const fetchTree = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const res = await load();
      if (cancelled.current) return;
      setState(res.ok ? { kind: "ready", tree: { people: res.people, relationships: res.relationships } } : { kind: "error", reason: res.reason });
    } catch {
      if (!cancelled.current) setState({ kind: "error", reason: "failed" });
    }
  }, [load]);

  useEffect(() => {
    cancelled.current = false;
    // Loading the tree is the point of opening this dialog.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void fetchTree();
    return () => {
      cancelled.current = true;
    };
  }, [fetchTree]);

  const tree = state.kind === "ready" ? state.tree : null;
  const bounds = useMemo(() => {
    if (!tree || tree.people.length === 0) return null;
    const { nodes, edges } = buildGraphElements(tree.people, tree.relationships, lang);
    return posterBounds(nodes, edges);
  }, [tree, lang]);
  const plans = useMemo(() => (bounds ? new Map(PAPER_IDS.map((id) => [id, planTiles(bounds, id, nameSize)])) : null), [bounds, nameSize]);
  const plan = plans?.get(paper) ?? null;  const busy = progress !== null;

  async function generate() {
    if (!tree || busy) return;
    setFailed(false);
    setProgress("starting");
    try {
      const { buildPosterPdf, PosterCancelled } = await import("@/lib/print/poster-pdf");
      try {
        const printedOn = new Intl.DateTimeFormat(lang === "ar" ? "ar" : "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date());
        const result = await buildPosterPdf({
          ...tree,
          lang,
          paper,
          nameSize,
          printedOn,
          onProgress: (p) => {
            if (!cancelled.current) setProgress(p);
          },
          cancelled: () => cancelled.current,
        });
        saveFile(result.bytes, `big-fat-family-tree-${paper}${result.pages > 1 ? `-${result.pages}-pages` : ""}.pdf`);
        const note = result.missingPhotos > 0
          ? t(
              ` ${result.missingPhotos} ${result.missingPhotos === 1 ? "photo" : "photos"} couldn't be added, so those cards show initials.`,
              ` تعذّرت إضافة ${result.missingPhotos} من الصور، فتظهر الأحرف الأولى في بطاقاتها.`,
            )
          : "";
        toast.success(
          result.pages > 1
            ? t(`Your family tree is downloading: ${result.pages} pages of ${paper}. Page 1 shows how to put it together.${note}`, `جارٍ تنزيل شجرة العائلة: ${result.pages} صفحة بحجم ${paper}. الصفحة 1 تشرح كيف تجمعها.${note}`)
            : t(`Your ${paper} family tree is downloading.${note}`, `جارٍ تنزيل شجرة العائلة بحجم ${paper}.${note}`),
        );
        onClose();
      } catch (e) {
        if (e instanceof PosterCancelled) return;
        throw e;
      }
    } catch (e) {
      console.error("[tree-export] PDF failed:", e);
      if (!cancelled.current) {
        setFailed(true);
        setProgress(null);
      }
    }
  }

  const percent = (() => {
    if (progress === null || progress === "starting") return 2;
    const part = progress.total > 0 ? progress.done / progress.total : 0;
    if (progress.stage === "photos") return 2 + part * 48;
    if (progress.stage === "cards") return 50 + part * 30;
    if (progress.stage === "pages") return 80 + part * 16;
    return 97;
  })();
  // Screen readers hear each stage once; the running count stays on the progress bar.
  const stageLabel = (() => {
    if (progress === null || progress === "starting") return t("Getting started", "جارٍ البدء");
    if (progress.stage === "photos") return t("Adding photos", "إضافة الصور");
    if (progress.stage === "cards") return t("Adding names", "إضافة الأسماء");
    if (progress.stage === "pages") return t("Laying out the pages", "ترتيب الصفحات");
    return t("Saving your PDF", "جارٍ حفظ ملف PDF");
  })();
  const progressLabel = (() => {
    if (progress === null || progress === "starting") return t("Getting started…", "جارٍ البدء…");
    if (progress.stage === "photos") return t(`Adding photos: ${progress.done} of ${progress.total}`, `إضافة الصور: ${progress.done} من ${progress.total}`);
    if (progress.stage === "cards") return t(`Adding names: ${progress.done} of ${progress.total}`, `إضافة الأسماء: ${progress.done} من ${progress.total}`);
    if (progress.stage === "pages") return t(`Laying out page ${progress.done} of ${progress.total}`, `ترتيب الصفحة ${progress.done} من ${progress.total}`);
    return t("Saving your PDF…", "جارٍ حفظ ملف PDF…");
  })();

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        dir={lang === "ar" ? "rtl" : "ltr"}
        className="max-h-[92svh] w-[calc(100%-1.5rem)] overflow-y-auto rounded-[20px]"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocusTo?.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pe-8 font-heading text-xl font-bold leading-tight">
            {t("Download the whole family tree", "تنزيل شجرة العائلة كاملة")}
          </DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t(
              "Everyone, with their photo and name, printed big enough to read. A big family spreads over several pages that you join into one poster.",
              "الجميع بصورهم وأسمائهم، مطبوعين بحجم يسهل قراءته. العائلة الكبيرة تتوزع على عدة صفحات تجمعها في ملصق واحد.",
            )}
          </DialogDescription>
        </DialogHeader>

        {state.kind === "loading" && (
          <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--muted-foreground)]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t("Gathering the family…", "جارٍ جمع أفراد العائلة…")}
          </div>
        )}

        {state.kind === "error" && (
          <div role="alert" className="flex flex-col items-start gap-3 rounded-2xl bg-[var(--muted)] p-4 text-sm leading-relaxed text-[var(--foreground)]">
            <p className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden />
              {state.reason === "not-linked"
                ? t(
                    "Only members linked to their card on the tree can download it. Ask an admin to link your account.",
                    "يمكن للأعضاء المرتبطين ببطاقاتهم في الشجرة فقط تنزيلها. اطلب من أحد المشرفين ربط حسابك.",
                  )
                : t("We couldn't load the family just now. Check your connection and try again.", "تعذّر تحميل العائلة الآن. تحقق من اتصالك وحاول مرة أخرى.")}
            </p>
            {state.reason === "failed" && (
              <button type="button" onClick={() => void fetchTree()} className="inline-flex h-11 items-center rounded-full border border-[var(--border-strong)] bg-[var(--card)] px-5 font-semibold hover:bg-[var(--background)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                {t("Try again", "حاول مرة أخرى")}
              </button>
            )}
          </div>
        )}

        {state.kind === "ready" && !plan && (
          <p className="rounded-2xl bg-[var(--muted)] p-4 text-sm text-[var(--foreground)]">
            {t("There's no one on the tree yet. Add the first person, then come back to print it.", "لا يوجد أحد في الشجرة بعد. أضف أول شخص ثم عد لطباعتها.")}
          </p>
        )}

        {plan && plans && (
          <>
            <fieldset disabled={busy} className="grid gap-2">
              <legend className="mb-2 text-sm font-semibold text-[var(--foreground)]">{t("How big should names print?", "ما حجم الأسماء عند الطباعة؟")}</legend>
              {NAME_SIZE_IDS.map((id) => {
                const on = nameSize === id;
                const choice = NAME_CHOICES[id];
                return (
                  <label
                    key={id}
                    className={cn(
                      "flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl border px-4 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                      on ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border-strong)] hover:bg-[var(--muted)]",
                      busy && "cursor-not-allowed opacity-60",
                    )}
                  >
                    <input type="radio" name="name-size" value={id} checked={on} onChange={() => setNameSize(id)} className="h-4 w-4 shrink-0 accent-[var(--primary)]" />
                    <span className="min-w-0 flex-1 text-[13px] leading-snug">
                      <span className="block text-sm font-semibold text-[var(--foreground)]">{lang === "ar" ? choice.ar : choice.en}</span>
                      <span className="block text-[var(--muted-foreground)]">{lang === "ar" ? choice.hintAr : choice.hintEn}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            <fieldset disabled={busy} className="grid gap-2">
              <legend className="mb-2 text-sm font-semibold text-[var(--foreground)]">{t("Paper you'll print on", "الورق الذي ستطبع عليه")}</legend>
              <div className="grid grid-cols-5 gap-1.5">
                {PAPER_IDS.map((id) => {
                  const on = paper === id;
                  const sheets = plans.get(id)!.pages;
                  return (
                    <label
                      key={id}
                      className={cn(
                        "flex min-h-14 cursor-pointer flex-col items-center justify-center rounded-2xl border px-1 py-2 text-center transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                        on ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border-strong)] hover:bg-[var(--muted)]",
                        busy && "cursor-not-allowed opacity-60",
                      )}
                    >
                      <input type="radio" name="paper" value={id} checked={on} onChange={() => setPaper(id)} className="sr-only" />
                      <span className="text-base font-bold text-[var(--foreground)]">{id}</span>
                      <span className="text-[11.5px] leading-tight text-[var(--muted-foreground)]">
                        {sheets === 1 ? t("1 page", "صفحة واحدة") : t(`${sheets} pages`, `${sheets} صفحة`)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <div aria-live="polite" className="rounded-2xl bg-[var(--muted)] px-4 py-3 text-[13px] leading-relaxed text-[var(--foreground)]">
              {plan.tiles === 1 ? (
                <p>{t(`Fits on one ${paper} page.`, `تتسع في صفحة واحدة بحجم ${paper}.`)}</p>
              ) : (
                <p>
                  {t(
                    `${plan.tiles} pages of ${paper} (${plan.columns} across, ${plan.rows} down), plus a first page showing how to join them. Joined, the poster is about ${(plan.posterMm[0] / 1000).toFixed(1)} × ${(plan.posterMm[1] / 1000).toFixed(1)} m.`,
                    `${plan.tiles} صفحة بحجم ${paper} (${plan.columns} بالعرض و${plan.rows} بالطول)، وصفحة أولى تشرح كيف تجمعها. عند تجميعها يصبح الملصق نحو ${(plan.posterMm[0] / 1000).toFixed(1)} × ${(plan.posterMm[1] / 1000).toFixed(1)} م.`,
                  )}
                </p>
              )}
              {plan.tiles > MANY_PAGES && (
                <p className="mt-1 font-semibold text-[var(--primary)]">
                  {t("That's a lot of pages. Bigger paper or smaller names means fewer.", "هذا عدد كبير من الصفحات. الورق الأكبر أو الأسماء الأصغر تعني صفحات أقل.")}
                </p>
              )}
              <p className="mt-1 text-[var(--muted-foreground)]">
                {t("Print at “Actual size” (100%) so the pages line up.", "اطبع بخيار «الحجم الفعلي» (100%) حتى تتطابق الصفحات.")}
              </p>
            </div>
            {failed && (
              <p role="alert" className="flex items-start gap-2 rounded-2xl bg-[var(--muted)] p-3 text-sm text-[var(--foreground)]">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden />
                {t("Something went wrong making the PDF. Please try again.", "حدث خطأ أثناء إنشاء ملف PDF. يرجى المحاولة مرة أخرى.")}
              </p>
            )}

            {busy ? (
              <div className="grid gap-2">
                <p role="status" className="sr-only">{stageLabel}</p>
                <p aria-hidden className="text-sm font-semibold text-[var(--foreground)]">{progressLabel}</p>
                <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-valuetext={progressLabel} aria-label={t("Making your PDF", "جارٍ إنشاء ملف PDF")} className="h-2.5 overflow-hidden rounded-full bg-[var(--muted)]">
                  <div className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200" style={{ width: `${percent}%` }} />
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void generate()}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--primary)] px-6 text-sm font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
              >
                <FileDown className="h-4 w-4" aria-hidden />
                {plan.pages > 1 ? t(`Download ${plan.pages}-page PDF`, `تنزيل PDF من ${plan.pages} صفحة`) : t(`Download ${paper} PDF`, `تنزيل PDF بحجم ${paper}`)}
              </button>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
