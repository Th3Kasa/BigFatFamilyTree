"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Check, FileDown, Loader2, Search, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCurrentPerson } from "@/components/providers/current-person-provider";
import type { PersonInput, RelationshipInput } from "@/lib/graph/transform";
import { matchesQuery } from "@/lib/kinship/search";
import { commonFamilyName } from "@/lib/people/stats";
import {
  composeOn,
  familyGroups,
  familyOfPerson,
  planFolds,
  readability,
  selectFamilies,
  type Composition,
  type FamilyGroup,
  type Readability,
} from "@/lib/print/poster-compose";
import { PAPER_IDS, absolutePositions, paperName, type PaperId } from "@/lib/print/poster-layout";
import { coupleLine, soloAnchor } from "@/lib/graph/geometry";
import { NODE_HEIGHT, NODE_WIDTH } from "@/lib/graph/node-size";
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
/** Who is on the poster. */
type Who = { kind: "all" } | { kind: "parents" } | { kind: "grandparents" } | { kind: "pick"; ids: string[] };

const READABILITY: Record<Readability, { en: string; ar: string; tone: string }> = {
  wall: { en: "Easy to read on the wall", ar: "سهلة القراءة على الحائط", tone: "text-[#2F6B3F]" },
  close: { en: "Best read up close", ar: "تُقرأ بشكل أفضل عن قرب", tone: "text-[var(--foreground)]" },
  small: { en: "Names print small", ar: "الأسماء تُطبع صغيرة", tone: "text-[var(--primary)]" },
  unreadable: { en: "Too small to read", ar: "أصغر من أن تُقرأ", tone: "text-[var(--muted-foreground)]" },
};

/** A poster this many people or more: suggest picking families, since names get small. */
const BIG_FAMILY = 120;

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

const joinNames = (names: string[], lang: Lang) =>
  names.length <= 1 ? names[0] ?? "" : `${names.slice(0, -1).join(lang === "ar" ? "، " : ", ")} ${lang === "ar" ? "و" : "and"} ${names[names.length - 1]}`;

/** Picks who is on the poster and the paper it prints on, shows a preview, then builds and saves the PDF. */
export function TreeExportDialog({ lang, onClose, load, returnFocusTo }: Props) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const me = useCurrentPerson();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [who, setWho] = useState<Who>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [chosenPaper, setChosenPaper] = useState<PaperId | null>(null);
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

  const tree = state.kind === "ready" && state.tree.people.length > 0 ? state.tree : null;
  const groups = useMemo(() => (tree ? familyGroups(tree.people, tree.relationships, lang) : []), [tree, lang]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const mine = useMemo(() => (tree && me ? familyOfPerson(tree.people, tree.relationships, me.id) : { parents: null, grandparents: null }), [tree, me]);

  const pickedIds = useMemo(() => {
    if (who.kind === "parents") return mine.parents ? [mine.parents] : [];
    if (who.kind === "grandparents") return mine.grandparents ? [mine.grandparents] : [];
    if (who.kind === "pick") return who.ids;
    return null;
  }, [who, mine]);

  const subset = useMemo(() => {
    if (!tree) return null;
    if (pickedIds == null) return tree;
    if (pickedIds.length === 0) return null;
    return selectFamilies(tree.people, tree.relationships, pickedIds);
  }, [tree, pickedIds]);

  const plans = useMemo(() => (subset ? planFolds(subset.people, subset.relationships, lang) : []), [subset, lang]);
  const compositions = useMemo(() => new Map(PAPER_IDS.map((id) => [id, composeOn(plans, id)] as const)), [plans]);
  const recommended = useMemo<PaperId | null>(() => {
    const fits = PAPER_IDS.filter((id) => id !== "A4" || readability(compositions.get(id)?.namePt ?? 0) === "wall");
    return fits.find((id) => readability(compositions.get(id)?.namePt ?? 0) === "wall") ?? (compositions.get("A0") ? "A0" : null);
  }, [compositions]);
  const paper = chosenPaper ?? recommended;
  const composition: Composition | null = paper ? compositions.get(paper) ?? null : null;
  const level = composition ? readability(composition.namePt) : null;

  const familyName = useMemo(() => (subset ? commonFamilyName(subset.people, lang) : null), [subset, lang]);
  const title = (() => {
    if (pickedIds && pickedIds.length === 1) {
      const g = groupById.get(pickedIds[0]);
      if (g) return t(`The family of ${joinNames(g.heads, lang)}`, `عائلة ${joinNames(g.heads, lang)}`);
    }
    return familyName ? t(`The ${familyName} Family`, `عائلة ${familyName}`) : t("Our Family Tree", "شجرة عائلتنا");
  })();

  const busy = progress !== null;
  const choose = (next: Who) => {
    setWho(next);
    setChosenPaper(null);
  };

  async function generate() {
    if (!composition || busy) return;
    setFailed(false);
    setProgress("starting");
    try {
      const { buildPosterPdf, PosterCancelled } = await import("@/lib/print/poster-pdf");
      try {
        const printedOn = new Intl.DateTimeFormat(lang === "ar" ? "ar" : "en-GB", { day: "numeric", month: "long", year: "numeric" }).format(new Date());
        const result = await buildPosterPdf({
          composition,
          people: subset!.people,
          lang,
          title,
          familyName,
          printedOn,
          onProgress: (p) => {
            if (!cancelled.current) setProgress(p);
          },
          cancelled: () => cancelled.current,
        });
        const slug = paper!.replace(/^F/, "");
        saveFile(result.bytes, `family-tree-poster-${slug}.pdf`);
        const note = result.missingPhotos > 0
          ? t(
              ` ${result.missingPhotos} ${result.missingPhotos === 1 ? "photo" : "photos"} couldn't be added, so those cards show initials.`,
              ` تعذّرت إضافة ${result.missingPhotos} من الصور، فتظهر الأحرف الأولى في بطاقاتها.`,
            )
          : "";
        toast.success(t(`Your ${paperName(paper!, lang)} poster is downloading.${note}`, `جارٍ تنزيل الملصق بحجم ${paperName(paper!, lang)}.${note}`));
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
    if (progress.stage === "photos") return 2 + part * 58;
    if (progress.stage === "cards") return 60 + part * 36;
    return 97;
  })();
  // Screen readers hear each stage once; the running count stays on the progress bar.
  const stageLabel = (() => {
    if (progress === null || progress === "starting") return t("Getting started", "جارٍ البدء");
    if (progress.stage === "photos") return t("Adding photos", "إضافة الصور");
    if (progress.stage === "cards") return t("Adding names", "إضافة الأسماء");
    return t("Saving your poster", "جارٍ حفظ الملصق");
  })();
  const progressLabel = (() => {
    if (progress === null || progress === "starting") return t("Getting started…", "جارٍ البدء…");
    if (progress.stage === "photos") return t(`Adding photos: ${progress.done} of ${progress.total}`, `إضافة الصور: ${progress.done} من ${progress.total}`);
    if (progress.stage === "cards") return t(`Adding names: ${progress.done} of ${progress.total}`, `إضافة الأسماء: ${progress.done} من ${progress.total}`);
    return t("Saving your poster…", "جارٍ حفظ الملصق…");
  })();

  const peopleCount = subset?.people.filter((p) => !p.is_placeholder).length ?? 0;
  const whoOptions: { id: Who["kind"]; label: string; hint: string; show: boolean }[] = [
    { id: "all", label: t("The whole family", "العائلة كاملة"), hint: t(`Everyone on the tree: ${tree?.people.length ?? 0} people`, `كل من في الشجرة: ${tree?.people.length ?? 0} شخص`), show: true },
    {
      id: "parents",
      label: t("My parents' family", "عائلة والديّ"),
      hint: mine.parents ? t(`You, your brothers and sisters, and everyone after you: ${groupById.get(mine.parents)?.size ?? 0} people`, `أنت وإخوتك وكل من بعدكم: ${groupById.get(mine.parents)?.size ?? 0} شخص`) : "",
      show: !!mine.parents,
    },
    {
      id: "grandparents",
      label: t("My grandparents' family", "عائلة جدّي وجدّتي"),
      hint: mine.grandparents ? t(`Your grandparents and all their descendants: ${groupById.get(mine.grandparents)?.size ?? 0} people`, `جدّاك وكل ذريتهما: ${groupById.get(mine.grandparents)?.size ?? 0} شخص`) : "",
      show: !!mine.grandparents,
    },
    { id: "pick", label: t("Choose families", "اختر العائلات"), hint: t("Tick the branches you want on the poster", "حدّد الفروع التي تريدها في الملصق"), show: groups.length > 1 },
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        dir={lang === "ar" ? "rtl" : "ltr"}
        className="max-h-[92svh] w-[calc(100%-1.5rem)] max-w-xl overflow-y-auto rounded-[20px]"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          returnFocusTo?.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="pe-8 font-heading text-xl font-bold leading-tight">{t("Print your family tree poster", "اطبع ملصق شجرة عائلتك")}</DialogTitle>
          <DialogDescription className="leading-relaxed">
            {t(
              "One sheet, ready to frame. Big branches get their own numbered panel, so every name stays readable.",
              "ورقة واحدة جاهزة للتأطير. الفروع الكبيرة تأخذ لوحة مرقّمة خاصة بها، فتبقى كل الأسماء واضحة.",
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

        {state.kind === "ready" && !tree && (
          <p className="rounded-2xl bg-[var(--muted)] p-4 text-sm text-[var(--foreground)]">
            {t("There's no one on the tree yet. Add the first person, then come back to print it.", "لا يوجد أحد في الشجرة بعد. أضف أول شخص ثم عد لطباعتها.")}
          </p>
        )}

        {tree && (
          <>
            <fieldset disabled={busy} className="grid gap-2">
              <legend className="mb-2 text-sm font-semibold text-[var(--foreground)]">{t("1. Who's on the poster?", "1. من في الملصق؟")}</legend>
              {whoOptions.filter((o) => o.show).map((o) => {
                const on = who.kind === o.id;
                return (
                  <label
                    key={o.id}
                    className={cn(
                      "flex min-h-12 cursor-pointer items-center gap-3 rounded-2xl border px-4 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                      on ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border-strong)] hover:bg-[var(--muted)]",
                      busy && "cursor-not-allowed opacity-60",
                    )}
                  >
                    <input
                      type="radio"
                      name="who"
                      value={o.id}
                      checked={on}
                      onChange={() => choose(o.id === "pick" ? { kind: "pick", ids: who.kind === "pick" ? who.ids : [] } : ({ kind: o.id } as Who))}
                      className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                    />
                    <span className="min-w-0 flex-1 text-[13px] leading-snug">
                      <span className="block text-sm font-semibold text-[var(--foreground)]">{o.label}</span>
                      <span className="block text-[var(--muted-foreground)]">{o.hint}</span>
                    </span>
                  </label>
                );
              })}
              {who.kind === "pick" && (
                <FamilyPicker
                  lang={lang}
                  groups={groups}
                  groupById={groupById}
                  ids={who.ids}
                  query={query}
                  onQuery={setQuery}
                  onChange={(ids) => choose({ kind: "pick", ids })}
                />
              )}
              {who.kind === "all" && tree.people.length >= BIG_FAMILY && (
                <p className="text-[13px] leading-relaxed text-[var(--muted-foreground)]">
                  {t("Tip: a poster of one branch prints names larger, and makes a lovely gift for that family.", "نصيحة: ملصق لفرع واحد يطبع الأسماء بحجم أكبر، ويصنع هدية جميلة لتلك العائلة.")}
                </p>
              )}
            </fieldset>

            {!subset ? (
              <p className="rounded-2xl bg-[var(--muted)] p-4 text-sm text-[var(--foreground)]">{t("Tick at least one family to see your poster.", "حدّد عائلة واحدة على الأقل لترى الملصق.")}</p>
            ) : (
              <>
                <fieldset disabled={busy} className="grid gap-2">
                  <legend className="mb-2 text-sm font-semibold text-[var(--foreground)]">{t("2. Paper size", "2. حجم الورق")}</legend>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {PAPER_IDS.map((id) => {
                      const c = compositions.get(id);
                      if (!c) return null;
                      const r = readability(c.namePt);
                      if (id === "A4" && r !== "wall") return null;
                      const on = paper === id;
                      const off = r === "unreadable";
                      return (
                        <label
                          key={id}
                          className={cn(
                            "relative flex min-h-16 flex-col justify-center rounded-2xl border px-3 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                            on ? "border-[var(--primary)] bg-[var(--primary-soft)]" : "border-[var(--border-strong)]",
                            off ? "cursor-not-allowed opacity-55" : "cursor-pointer hover:bg-[var(--muted)]",
                            busy && "cursor-not-allowed opacity-60",
                          )}
                        >
                          <input type="radio" name="paper" value={id} checked={on} disabled={off} onChange={() => setChosenPaper(id)} className="sr-only" />
                          <span className="flex items-center gap-1.5 text-base font-bold text-[var(--foreground)]">
                            {paperName(id, lang)}
                            {id === recommended && (
                              <span className="rounded-full bg-[var(--primary)] px-2 py-0.5 text-[10.5px] font-semibold leading-tight text-[var(--primary-foreground)]">{t("Recommended", "مُقترح")}</span>
                            )}
                          </span>
                          <span className={cn("text-[12px] font-medium leading-tight", READABILITY[r].tone)}>{lang === "ar" ? READABILITY[r].ar : READABILITY[r].en}</span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {composition && (
                  <div className="grid gap-2">
                    <p className="text-sm font-semibold text-[var(--foreground)]">{t("3. Your poster", "3. ملصقك")}</p>
                    <PosterPreview composition={composition} title={title} lang={lang} />
                    <div aria-live="polite" className="rounded-2xl bg-[var(--muted)] px-4 py-3 text-[13px] leading-relaxed text-[var(--foreground)]">
                      <p>
                        {t(
                          `${peopleCount} ${peopleCount === 1 ? "person" : "people"} on one ${paperName(paper!, lang)} sheet${composition.folds > 0 ? `, with ${composition.folds} numbered family ${composition.folds === 1 ? "panel" : "panels"}` : ""}. Names print at about ${Math.round(composition.namePt)} pt.`,
                          `${peopleCount} شخص على ورقة واحدة بحجم ${paperName(paper!, lang)}${composition.folds > 0 ? `، مع ${composition.folds} لوحة عائلية مرقّمة` : ""}. تُطبع الأسماء بحجم ${Math.round(composition.namePt)} نقطة تقريبًا.`,
                        )}
                      </p>
                      {level !== "wall" && (
                        <p className="mt-1 font-semibold text-[var(--primary)]">
                          {paper === "A0"
                            ? t("For bigger names, choose fewer families.", "لأسماء أكبر، اختر عائلات أقل.")
                            : t("Bigger paper, or fewer families, prints names larger.", "الورق الأكبر أو عائلات أقل يعني أسماء أكبر.")}
                        </p>
                      )}
                      <p className="mt-1 text-[var(--muted-foreground)]">
                        {t("Print shops print A2 to A0 and poster sizes. At home, A3 works on many printers.", "محلات الطباعة تطبع من A2 إلى A0 وأحجام الملصقات. في المنزل، تعمل A3 على كثير من الطابعات.")}
                      </p>
                    </div>
                  </div>
                )}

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
                    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-valuetext={progressLabel} aria-label={t("Making your poster", "جارٍ إنشاء الملصق")} className="h-2.5 overflow-hidden rounded-full bg-[var(--muted)]">
                      <div className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200" style={{ width: `${percent}%` }} />
                    </div>
                  </div>
                ) : (
                  composition && (
                    <button
                      type="button"
                      onClick={() => void generate()}
                      className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--primary)] px-6 text-sm font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
                    >
                      <FileDown className="h-4 w-4" aria-hidden />
                      {t(`Download ${paperName(paper!, lang)} poster`, `تنزيل الملصق بحجم ${paperName(paper!, lang)}`)}
                    </button>
                  )
                )}
              </>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Tick families to print; a family inside a ticked one is already on the poster. */
function FamilyPicker({
  lang,
  groups,
  groupById,
  ids,
  query,
  onQuery,
  onChange,
}: {
  lang: Lang;
  groups: FamilyGroup[];
  groupById: Map<string, FamilyGroup>;
  ids: string[];
  query: string;
  onQuery: (q: string) => void;
  onChange: (ids: string[]) => void;
}) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const chosen = new Set(ids);
  const shown = query.trim() ? groups.filter((g) => g.headPeople.some((p) => matchesQuery(p, query))) : groups;
  const totalPeople = (() => {
    const tops = ids.filter((id) => !(groupById.get(id)?.ancestors ?? []).some((a) => chosen.has(a)));
    return tops.reduce((s, id) => s + (groupById.get(id)?.size ?? 0), 0);
  })();
  return (
    <div className="grid gap-2 rounded-2xl border border-[var(--border-strong)] p-3">
      <label className="relative block">
        <span className="sr-only">{t("Search families by name", "ابحث عن العائلات بالاسم")}</span>
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-foreground)]" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t("Search by name, like Karim", "ابحث بالاسم، مثل كريم")}
          className="h-11 w-full rounded-full border border-[var(--border-strong)] bg-[var(--card)] ps-9 pe-4 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        />
      </label>
      <ul className="grid max-h-60 gap-1 overflow-y-auto" aria-label={t("Families", "العائلات")}>
        {shown.length === 0 && <li className="px-2 py-3 text-[13px] text-[var(--muted-foreground)]">{t("No family has that name. Try another spelling.", "لا توجد عائلة بهذا الاسم. جرّب تهجئة أخرى.")}</li>}
        {shown.map((g) => {
          const insideChosen = g.ancestors.some((a) => chosen.has(a));
          const on = chosen.has(g.id) || insideChosen;
          return (
            <li key={g.id}>
              <label className={cn("flex min-h-11 items-center gap-3 rounded-xl px-2 py-1.5 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]", insideChosen ? "cursor-default" : "cursor-pointer hover:bg-[var(--muted)]")}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={insideChosen}
                  onChange={() => onChange(chosen.has(g.id) ? ids.filter((x) => x !== g.id) : [...ids.filter((x) => !groupById.get(x)?.ancestors.includes(g.id)), g.id])}
                  className="h-4 w-4 shrink-0 accent-[var(--primary)]"
                />
                <span className="min-w-0 flex-1 text-[13px] leading-snug">
                  <span className="block font-semibold text-[var(--foreground)]">{joinNames(g.heads, lang)}</span>
                  <span className="block text-[var(--muted-foreground)]">
                    {insideChosen
                      ? t("Already included", "مشمولة بالفعل")
                      : t(`Generation ${g.generation + 1} · ${g.size} people`, `الجيل ${g.generation + 1} · ${g.size} شخص`)}
                  </span>
                </span>
                {chosen.has(g.id) && <Check className="h-4 w-4 shrink-0 text-[var(--primary)]" aria-hidden />}
              </label>
            </li>
          );
        })}
      </ul>
      <p className="text-[12.5px] text-[var(--muted-foreground)]" aria-live="polite">
        {ids.length === 0 ? t("Nothing ticked yet.", "لم تحدد شيئًا بعد.") : t(`${totalPeople} people chosen.`, `تم اختيار ${totalPeople} شخص.`)}
      </p>
    </div>
  );
}

/** A small drawing of the sheet: frame, title, family panels and a mark for every person. */
function PosterPreview({ composition: c, title, lang }: { composition: Composition; title: string; lang: Lang }) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const cards = useMemo(
    () =>
      c.blocks.flatMap((p) =>
        [...absolutePositions(p.block.nodes).entries()].map(([id, r]) => ({
          key: `${p.block.id}:${id}`,
          x: p.left + r.x * p.scale,
          y: p.top + r.y * p.scale,
          ink: p.tone?.ink ?? "#5B3A1E",
        })),
      ),
    [c],
  );
  // The family lines, simplified to straight strokes: enough to read the preview as a tree.
  const lines = useMemo(
    () =>
      c.blocks.flatMap((p) => {
        const at = absolutePositions(p.block.nodes);
        const X = (x: number) => p.left + x * p.scale;
        const Y = (y: number) => p.top + y * p.scale;
        const out: string[] = [];
        for (const e of p.block.edges) {
          const d = e.data;
          if (d?.edgeKind === "spouse") {
            const a = at.get(e.source);
            const b = at.get(e.target);
            if (a && b) out.push(coupleLine(a, b, d.lane ?? 0).points.map((pt, i) => `${i ? "L" : "M"}${X(pt.x)} ${Y(pt.y)}`).join(" "));
          } else if (d?.edgeKind === "family-branch") {
            const [aId, bId] = d.partnerNodeIds ?? [null, null];
            const a = aId ? at.get(aId) : undefined;
            if (!a) continue;
            const b = bId ? at.get(bId) : undefined;
            const start = b ? coupleLine(a, b, d.lane ?? 0).anchor : soloAnchor(a);
            const kids = (d.childIds ?? []).map((id) => at.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
            if (kids.length === 0) continue;
            const top = Math.min(...kids.map((k) => k.y));
            const mid = (Math.max(start.y, a.y + NODE_HEIGHT) + top) / 2;
            const xs = kids.map((k) => k.x + NODE_WIDTH / 2);
            let path = `M${X(start.x)} ${Y(start.y)} V${Y(mid)} M${X(Math.min(start.x, ...xs))} ${Y(mid)} H${X(Math.max(start.x, ...xs))}`;
            for (const k of kids) path += ` M${X(k.x + NODE_WIDTH / 2)} ${Y(mid)} V${Y(k.y)}`;
            out.push(path);
          }
        }
        return out.map((d, i) => ({ key: `${p.block.id}:${i}`, d }));
      }),
    [c],
  );
  const w = 160 * c.scale;
  const h = 128 * c.scale;
  return (
    <div className="flex justify-center rounded-2xl bg-[var(--muted)] p-3">
      <svg
        role="img"
        aria-label={t(
          `Preview: ${title}, on one ${c.orientation} sheet with ${c.folds} family panels`,
          `معاينة: ${title}، على ورقة واحدة ${c.orientation === "portrait" ? "طولية" : "عرضية"} مع ${c.folds} لوحة عائلية`,
        )}
        viewBox={`0 0 ${c.pageWidth} ${c.pageHeight}`}
        className="h-auto max-h-72 w-auto max-w-full bg-white shadow-sm"
        style={{ aspectRatio: `${c.pageWidth} / ${c.pageHeight}` }}
      >
        <rect x={c.frame.x} y={c.frame.y} width={c.frame.width} height={c.frame.height} fill="none" stroke="#7A1631" strokeWidth={Math.max(2, c.pageWidth / 400)} />
        <rect x={c.title.x + c.title.width * 0.25} y={c.title.y + c.title.height * 0.18} width={c.title.width * 0.5} height={c.title.height * 0.4} rx={c.title.height * 0.08} fill="#7A1631" opacity={0.85} />
        <rect x={c.title.x + c.title.width * 0.35} y={c.title.y + c.title.height * 0.7} width={c.title.width * 0.3} height={c.title.height * 0.12} rx={c.title.height * 0.05} fill="#6B5B5E" opacity={0.6} />
        {c.blocks.map((p) =>
          p.tone ? <rect key={p.block.id} x={p.x} y={p.y} width={p.width} height={p.height} rx={Math.min(24 * c.scale, p.width * 0.04)} fill={p.tone.tint} stroke={p.tone.ink} strokeOpacity={0.5} strokeWidth={Math.max(1, c.pageWidth / 900)} /> : null,
        )}
        {lines.map((l) => (
          <path key={l.key} d={l.d} fill="none" stroke="#5B3A1E" strokeWidth={Math.max(1.5, 5 * c.scale)} strokeLinejoin="round" />
        ))}
        {cards.map((k) => (
          <rect key={k.key} x={k.x} y={k.y} width={w} height={h} rx={w * 0.1} fill="#FFFFFF" stroke={k.ink} strokeWidth={Math.max(0.8, w * 0.05)} />
        ))}
      </svg>
    </div>
  );
}
