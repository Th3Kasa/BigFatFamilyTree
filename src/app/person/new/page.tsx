import Link from "next/link";
import { asc, eq, isNull } from "drizzle-orm";
import { getSessionUser } from "@/lib/auth/session";
import { people as peopleTable } from "@/lib/db/schema";
import { isUuid } from "@/lib/db/ids";
import { firstOrNull, memberRead } from "@/lib/data/read";
import { nameColumns } from "@/lib/data/people";
import { getLang } from "@/lib/lang/server";
import { createPerson } from "@/lib/actions/people";
import { PersonStepper } from "@/components/person/PersonStepper";

type Props = {
  searchParams: Promise<{ father?: string; mother?: string; spouse?: string }>;
};

export default async function NewPersonPage({ searchParams }: Props) {
  const sp = await searchParams;
  const [user, lang] = await Promise.all([getSessionUser(), getLang()]);
  const uid = user?.id;

  const fatherId = sp.father ?? null;
  const motherId = sp.mother ?? null;
  const spouseId = sp.spouse ?? null;

  // A prefilled parent/spouse: its two given names. An id that is not a uuid
  // matches no one (no query is made for it).
  const givenNames = (id: string | null, label: string) =>
    id && isUuid(id)
      ? memberRead(
          uid,
          label,
          async (tx) =>
            firstOrNull(
              await tx
                .select({ given_en: peopleTable.given_en, given_ar: peopleTable.given_ar })
                .from(peopleTable)
                .where(eq(peopleTable.id, id))
                .limit(2),
            ),
          null,
        )
      : Promise.resolve(null);

  const [people, fatherRow, motherRow, spouseRow] = await Promise.all([
    memberRead(
      uid,
      "person/new:people",
      (tx) => tx.select(nameColumns).from(peopleTable).where(isNull(peopleTable.deleted_at)).orderBy(asc(peopleTable.given_en)),
      null,
    ),
    givenNames(fatherId, "person/new:father"),
    givenNames(motherId, "person/new:mother"),
    givenNames(spouseId, "person/new:spouse"),
  ]);

  function pickName(row: { given_en?: string | null; given_ar?: string | null } | null) {
    if (!row) return null;
    return (lang === "ar" ? (row.given_ar ?? row.given_en) : (row.given_en ?? row.given_ar)) ?? null;
  }

  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const spouseName = pickName(spouseRow) ?? "";
  const pageTitle = spouseId
    ? t(`Add ${spouseName}'s spouse`, `إضافة زوج/زوجة ${spouseName}`)
    : t("Add a person", "إضافة شخص");

  return (
    <div className="flex flex-col items-center px-3 py-6 sm:px-5 sm:py-8">
      <div className="w-full max-w-lg">
        <Link
          href="/"
          className="mb-4 inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
        >
          <span aria-hidden className="rtl:rotate-180">←</span>
          {t("Back to the tree", "العودة إلى الشجرة")}
        </Link>

        <h1 className="font-heading mb-6 text-2xl font-bold text-[var(--foreground)] sm:text-[28px]">
          {pageTitle}
        </h1>

        <PersonStepper
          action={createPerson}
          people={people ?? []}
          lang={lang}
          fatherId={fatherId}
          motherIdProp={motherId}
          fatherName={pickName(fatherRow)}
          motherName={pickName(motherRow)}
          spouseId={spouseId}
        />
      </div>
    </div>
  );
}
