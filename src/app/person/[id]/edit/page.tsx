import { notFound, redirect } from "next/navigation";
import { and, asc, eq, isNull } from "drizzle-orm";
import { people as peopleTable, profiles } from "@/lib/db/schema";
import { firstOrNull, memberRead } from "@/lib/data/read";
import { nameColumns } from "@/lib/data/people";
import { getSessionUser } from "@/lib/auth/session";
import { getLang } from "@/lib/lang/server";
import { getDisplayName } from "@/lib/utils";
import { updatePerson } from "@/lib/actions/people";
import { PersonForm } from "@/components/forms/PersonForm";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { BackButton } from "@/components/person/BackButton";
import { withSignedPhotos } from "@/lib/storage/photos";
import { canEditPerson } from "@/lib/people/edit-scope";

type Props = { params: Promise<{ id: string }> };

export default async function EditPersonPage({ params }: Props) {
  const { id } = await params;
  const [lang, user] = await Promise.all([getLang(), getSessionUser()]);
  const uid = user?.id;

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const match = UUID_RE.test(id) ? eq(peopleTable.id, id) : eq(peopleTable.slug, id);

  const [person, people] = await Promise.all([
    memberRead(
      uid,
      "person/edit:person",
      async (tx) => firstOrNull(await tx.select().from(peopleTable).where(and(match, isNull(peopleTable.deleted_at))).limit(2)),
      null,
    ),
    memberRead(
      uid,
      "person/edit:people",
      (tx) => tx.select(nameColumns).from(peopleTable).where(isNull(peopleTable.deleted_at)).orderBy(asc(peopleTable.given_en)),
      null,
    ),
  ]);

  // Signed out, the person can't be read (RLS), so this is a 404 before the
  // sign-in redirect below, as it always was.
  if (!person) notFound();

  // Only people in the member's close family can be edited (RLS enforces it too).
  if (!user) redirect("/login");
  const viewer = await memberRead(
    uid,
    "person/edit:role",
    async (tx, me) => firstOrNull(await tx.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, me)).limit(2)),
    null,
  );
  const canEdit = await memberRead(uid, "person/edit:can-edit", (tx) => canEditPerson(tx, viewer?.role, person.id), false);
  if (!canEdit) {
    redirect(`/person/${encodeURIComponent(person.slug ?? person.id)}`);
  }
  const personWithPhoto = (await withSignedPhotos(null, [person]))[0];

  const updateThisPerson = updatePerson.bind(null, person.id);
  const name = getDisplayName(person, lang);
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);

  return (
    <div className="px-3 py-6 sm:px-5 sm:py-8">
      <div className="max-w-2xl mx-auto w-full">
        <div className="mb-4">
          <BackButton label={t("Back to profile", "العودة إلى الملف")} />
        </div>

        <Card>
          <CardHeader>
            <h1 className="font-heading text-2xl font-bold leading-tight text-[var(--foreground)]">
              {t(`Edit ${name}`, `تعديل بيانات ${name}`)}
            </h1>
          </CardHeader>
          <CardContent>
            <PersonForm
              action={updateThisPerson}
              initialData={personWithPhoto}
              people={people ?? []}
              lang={lang}
              submitLabel={t("Save changes", "حفظ التغييرات")}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
