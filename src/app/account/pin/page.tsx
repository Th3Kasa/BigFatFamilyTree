import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getLang } from "@/lib/lang/server";
import { eq } from "drizzle-orm";
import { profiles } from "@/lib/db/schema";
import { firstOrNull, memberRead } from "@/lib/data/read";
import { getAccountUser } from "@/lib/auth/session";
import Link from "next/link";
import { hasRealEmail } from "@/lib/auth/pin-setup";
import { ChangePinForm } from "@/components/auth/ChangePinForm";
import { cardClass, displayFont } from "@/components/members/primitives";

export const metadata: Metadata = { title: "Change my PIN" };
export const dynamic = "force-dynamic";

export default async function ChangePinPage() {
  const lang = await getLang();
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  const user = await getAccountUser();
  if (!user) redirect("/login?next=/account/pin");
  // Only PIN accounts have a PIN (app_metadata can't be edited by the member).
  if (user.app_metadata?.login !== "pin") redirect("/");
  // Admins with a real email sign in by email, never by PIN: give them a password instead.
  if (hasRealEmail(user.email)) {
    const profile = await memberRead(
      user.id,
      "account/pin",
      async (tx) =>
        firstOrNull(
          await tx
            .select({ role: profiles.role, is_super_admin: profiles.is_super_admin })
            .from(profiles)
            .where(eq(profiles.id, user.id))
            .limit(2),
        ),
      null,
    );
    if (profile?.role === "admin" || profile?.is_super_admin) redirect("/update-password");
  }

  return (
    <div className="mx-auto flex w-full max-w-[420px] flex-col gap-5 px-4 py-6 text-[#241517]">
      <div>
        <h1 className="text-[28px] font-bold leading-tight" style={displayFont(lang)}>
          {t("Change my PIN", "غيّر رمزي السري")}
        </h1>
        <p className="mt-1.5 text-[15px] text-[var(--muted-foreground)]">
          {t(
            "Choose a PIN only you know. You'll use it with your name and birthday to sign in.",
            "اختر رمزًا لا يعرفه غيرك. ستستخدمه مع اسمك وتاريخ ميلادك لتسجيل الدخول.",
          )}
        </p>
      </div>
      <div className={`${cardClass} p-5`}>
        <ChangePinForm lang={lang} />
      </div>
      {hasRealEmail(user.email) ? (
        <p className="text-center text-sm text-[var(--muted-foreground)]">
          {t("Forgot your PIN?", "نسيت رمزك؟")}{" "}
          <Link
            href="/account/pin/setup"
            className="inline-flex min-h-11 items-center font-semibold text-[var(--primary)] underline-offset-4 hover:underline"
          >
            {t("Set a new one with an email link", "عيّن رمزًا جديدًا برابط البريد")}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
