"use client";

import { useActionState, useId, useState } from "react";
import { PartialDateField } from "@/components/ui/partial-date-field";
import { formatPartialDate } from "@/lib/people/partial-date";
import { useFormStatus } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowRight, Check, SkipForward } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { PhotoUpload } from "@/components/forms/PhotoUpload";
import type { ActionState } from "@/lib/actions/people";

type PeopleLookup = {
  id?: string;
  given_en?: string | null;
  given_ar?: string | null;
  family_name_en?: string | null;
  family_name_ar?: string | null;
}[];

type Props = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  people: PeopleLookup;
  lang: "ar" | "en";
  fatherId?: string | null;
  motherIdProp?: string | null;
  fatherName?: string | null;
  motherName?: string | null;
  spouseId?: string | null;
};

// 16px text and 44px tall on phones so iOS doesn't zoom in on focus; 14px from tablet up.
const INPUT_CLS =
  "w-full min-h-11 border border-[var(--border)] rounded-lg px-3 py-2 text-base md:text-sm bg-[var(--background)] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus-visible:outline-none focus-visible:border-[var(--ring)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] transition";

const STEP_TITLES: { en: string; ar: string }[] = [
  { en: "Names", ar: "الأسماء" },
  { en: "Photo & Dates", ar: "الصورة والتواريخ" },
  { en: "Confirm", ar: "التأكيد" },
];

const variants = {
  enter: (dir: number) => ({ x: dir > 0 ? 60 : -60, opacity: 0 }),
  center: { x: 0, opacity: 1 },
  exit: (dir: number) => ({ x: dir > 0 ? -60 : 60, opacity: 0 }),
};

function SubmitButton({ label, savingLabel }: { label: string; savingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="w-full">
      {pending ? (
        <span className="flex items-center gap-2">
          <span aria-hidden className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
          {savingLabel}
        </span>
      ) : (
        <span className="flex items-center gap-2">
          <Check className="h-4 w-4" aria-hidden />
          {label}
        </span>
      )}
    </Button>
  );
}

export function PersonStepper({
  action,
  lang,
  fatherId,
  motherIdProp,
  fatherName,
  motherName,
  spouseId,
}: Props) {
  const [state, formAction] = useActionState(action, null);
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const uid = useId();
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const genderLabel = (g: "m" | "f") => (g === "m" ? t("Male", "ذكر") : t("Female", "أنثى"));

  const [fields, setFields] = useState({
    given_en: "",
    family_name_en: "",
    birth_date: "",
    death_date: "",
    gender: "m" as "m" | "f",
    notes_en: "",
  });

  const oneParent = fatherName ?? motherName;
  const parentBadge = fatherName && motherName
    ? t(`Adding child of ${fatherName} & ${motherName}`, `إضافة ابن أو ابنة ${fatherName} و${motherName}`)
    : oneParent
      ? t(`Adding child of ${oneParent}`, `إضافة ابن أو ابنة ${oneParent}`)
      : null;

  function goNext() { setDir(1); setStep((s) => Math.min(s + 1, 2)); }
  function goBack() { setDir(-1); setStep((s) => Math.max(s - 1, 0)); }
  function skipStep() { setDir(1); setStep((s) => Math.min(s + 1, 2)); }

  return (
    <div className="w-full max-w-lg mx-auto">
      {parentBadge && (
        <Badge variant="secondary" className="mb-4 text-xs">
          {parentBadge}
        </Badge>
      )}

      {/* Progress dots */}
      <div className="flex items-center justify-center gap-2 mb-6">
        {STEP_TITLES.map((titles, i) => {
          const title = t(titles.en, titles.ar);
          return (
            <button
              key={i}
              type="button"
              onClick={() => { if (i < step) { setDir(-1); setStep(i); } }}
              className="flex min-h-11 items-center gap-2 rounded-full px-1 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
              aria-label={title}
              aria-current={i === step ? "step" : undefined}
            >
              <span
                className={cn(
                  "h-2.5 w-2.5 rounded-full transition-all duration-200",
                  i === step
                    ? "bg-[var(--primary)] scale-125"
                    : i < step
                      ? "bg-[var(--primary)]/50"
                      : "bg-[var(--muted-foreground)]/30"
                )}
              />
              <span
                className={cn(
                  "text-xs transition-colors hidden sm:inline",
                  i === step ? "text-[var(--primary)] font-medium" : "text-[var(--muted-foreground)]"
                )}
              >
                {title}
              </span>
              {i < STEP_TITLES.length - 1 && (
                <span className="w-6 h-px bg-[var(--border)]" />
              )}
            </button>
          );
        })}
      </div>

      <Card>
        <CardContent className="p-6">
          <form action={formAction}>
            {/* Hidden fields (gender is submitted by its radio buttons) */}
            <input type="hidden" name="is_placeholder" value="false" />
            <input type="hidden" name="photo_url" value={photoUrl ?? ""} />
            {fatherId && <input type="hidden" name="father_id" value={fatherId} />}
            {motherIdProp && <input type="hidden" name="mother_id" value={motherIdProp} />}
            {spouseId && <input type="hidden" name="spouse_id" value={spouseId} />}
            <input type="hidden" name="given_en" value={fields.given_en} />
            <input type="hidden" name="given_ar" value="" />
            <input type="hidden" name="family_name_en" value={fields.family_name_en} />
            <input type="hidden" name="family_name_ar" value="" />
            <input type="hidden" name="notes_en" value={fields.notes_en} />
            <input type="hidden" name="notes_ar" value="" />
            <input type="hidden" name="birth_date" value={fields.birth_date} />
            <input type="hidden" name="death_date" value={fields.death_date} />
            <input type="hidden" name="father_name_en" value="" />
            <input type="hidden" name="father_name_ar" value="" />
            <input type="hidden" name="grandfather_name_en" value="" />
            <input type="hidden" name="grandfather_name_ar" value="" />
            <input type="hidden" name="great_grandfather_name_en" value="" />
            <input type="hidden" name="great_grandfather_name_ar" value="" />

            {state?.error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-[var(--destructive)]/10 border border-[var(--destructive)]/20 text-sm text-[var(--destructive)]">
                {state.error}
              </div>
            )}

            <div className="overflow-hidden">
              <AnimatePresence mode="wait" custom={dir}>
                {step === 0 && (
                  <motion.div
                    key="step0"
                    custom={dir}
                    variants={variants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={{ duration: 0.22, ease: "easeInOut" }}
                    className="space-y-5"
                  >
                    <div>
                      <label htmlFor={`${uid}-given`} className="block text-sm font-semibold text-[var(--foreground)] mb-2">
                        {t("Given name", "الاسم الأول")}
                      </label>
                      <input
                        id={`${uid}-given`}
                        className={INPUT_CLS}
                        autoComplete="off"
                        placeholder={t("e.g. Basem", "مثلًا: باسم")}
                        value={fields.given_en}
                        onChange={(e) => setFields((f) => ({ ...f, given_en: e.target.value }))}
                      />
                    </div>

                    <div>
                      <label htmlFor={`${uid}-family`} className="block text-sm font-semibold text-[var(--foreground)] mb-2">
                        {t("Family name", "اسم العائلة")}
                      </label>
                      <input
                        id={`${uid}-family`}
                        className={INPUT_CLS}
                        autoComplete="off"
                        placeholder={t("e.g. Morkos", "مثلًا: مرقس")}
                        value={fields.family_name_en}
                        onChange={(e) => setFields((f) => ({ ...f, family_name_en: e.target.value }))}
                      />
                    </div>

                    <div className="pt-2 flex justify-end">
                      <Button
                        type="button"
                        onClick={goNext}
                        disabled={!fields.given_en}
                      >
                        {t("Next", "التالي")}
                        <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
                      </Button>
                    </div>
                  </motion.div>
                )}

                {step === 1 && (
                  <motion.div
                    key="step1"
                    custom={dir}
                    variants={variants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={{ duration: 0.22, ease: "easeInOut" }}
                    className="space-y-5"
                  >
                    <div className="flex flex-col items-center gap-2">
                      <p className="text-xs text-[var(--muted-foreground)]">{t("Photo", "الصورة")}</p>
                      <PhotoUpload currentUrl={photoUrl} onUpload={setPhotoUrl} lang={lang} />
                    </div>

                    <div className="grid grid-cols-1 gap-4">
                      <PartialDateField
                        label={t("Birth date", "تاريخ الميلاد")}
                        lang={lang}
                        defaultValue={fields.birth_date}
                        onChange={(v) => setFields((f) => ({ ...f, birth_date: v }))}
                        inputClassName={INPUT_CLS}
                        labelClassName="block text-xs text-[var(--muted-foreground)] mb-1"
                      />
                      <PartialDateField
                        label={t("Death date", "تاريخ الوفاة")}
                        lang={lang}
                        defaultValue={fields.death_date}
                        onChange={(v) => setFields((f) => ({ ...f, death_date: v }))}
                        inputClassName={INPUT_CLS}
                        labelClassName="block text-xs text-[var(--muted-foreground)] mb-1"
                      />
                    </div>

                    <div className="pt-4 flex justify-between">
                      <Button type="button" variant="ghost" onClick={goBack}>
                        <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
                        {t("Back", "رجوع")}
                      </Button>
                      <div className="flex gap-2">
                        <Button type="button" variant="outline" onClick={skipStep}>
                          <SkipForward className="h-4 w-4 rtl:rotate-180" aria-hidden />
                          {t("Skip", "تخطَّ")}
                        </Button>
                        <Button type="button" onClick={goNext}>
                          {t("Next", "التالي")}
                          <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden />
                        </Button>
                      </div>
                    </div>
                  </motion.div>
                )}

                {step === 2 && (
                  <motion.div
                    key="step2"
                    custom={dir}
                    variants={variants}
                    initial="enter"
                    animate="center"
                    exit="exit"
                    transition={{ duration: 0.22, ease: "easeInOut" }}
                    className="space-y-5"
                  >
                    <fieldset>
                      <legend className="text-sm font-semibold text-[var(--foreground)] mb-3">{t("Gender", "الجنس")}</legend>
                      <div className="flex gap-3">
                        {(["m", "f"] as const).map((g) => (
                          <label
                            key={g}
                            className={cn(
                              "flex-1 flex min-h-11 items-center justify-center gap-2 py-2 rounded-lg border text-sm cursor-pointer transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--ring)]",
                              fields.gender === g
                                ? "border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)] font-medium"
                                : "border-[var(--border)] text-[var(--muted-foreground)] hover:border-[var(--primary)]/40"
                            )}
                          >
                            <input
                              type="radio"
                              name="gender"
                              value={g}
                              className="sr-only"
                              checked={fields.gender === g}
                              onChange={() => setFields((f) => ({ ...f, gender: g }))}
                            />
                            {genderLabel(g)}
                          </label>
                        ))}
                      </div>
                    </fieldset>

                    <div>
                      <label htmlFor={`${uid}-notes`} className="block text-xs text-[var(--muted-foreground)] mb-1">
                        {t("Notes", "ملاحظات")}
                      </label>
                      <textarea
                        id={`${uid}-notes`}
                        className={cn(INPUT_CLS, "resize-none")}
                        rows={3}
                        value={fields.notes_en}
                        onChange={(e) => setFields((f) => ({ ...f, notes_en: e.target.value }))}
                      />
                    </div>

                    {/* Summary */}
                    <div className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/40 p-4 space-y-2 text-sm">
                      <p className="text-xs font-semibold text-[var(--muted-foreground)] uppercase tracking-wide mb-3">
                        {t("Review before saving", "راجِع قبل الحفظ")}
                      </p>
                      <div className="flex justify-between gap-3">
                        <span className="text-[var(--muted-foreground)]">{t("Name", "الاسم")}</span>
                        <span className="font-medium">{fields.given_en || "—"} {fields.family_name_en}</span>
                      </div>
                      <div className="flex justify-between gap-3">
                        <span className="text-[var(--muted-foreground)]">{t("Gender", "الجنس")}</span>
                        <span className="font-medium">{genderLabel(fields.gender)}</span>
                      </div>
                      {(fields.birth_date || fields.death_date) && (
                        <div className="flex justify-between gap-3">
                          <span className="text-[var(--muted-foreground)]">{t("Dates", "التواريخ")}</span>
                          <span className="font-medium">
                            {formatPartialDate(fields.birth_date, lang) ?? t("Not set", "غير محدد")}
                            {fields.death_date ? ` – ${formatPartialDate(fields.death_date, lang) ?? fields.death_date}` : ""}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="pt-2 flex justify-between gap-3">
                      <Button type="button" variant="ghost" onClick={goBack}>
                        <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden />
                        {t("Back", "رجوع")}
                      </Button>
                      <SubmitButton label={t("Save", "حفظ")} savingLabel={t("Saving…", "جارٍ الحفظ…")} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
