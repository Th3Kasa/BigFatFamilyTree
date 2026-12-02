import { Suspense } from "react";
import Link from "next/link";
import type { AccountUser as User } from "@/lib/auth/account-user";
import { TopBar } from "@/components/shell/TopBar";
import { SideNav } from "@/components/shell/SideNav";
import { MobileTabBar } from "@/components/shell/MobileTabBar";
import { AddMenu } from "@/components/shell/AddMenu";
import { PeopleSheet } from "@/components/shell/PeopleSheet";
import { BirthdayNotice } from "@/components/shell/BirthdayNotice";
import { RoleProvider, type EditableScope } from "@/components/providers/role-provider";
import { WelcomeTour } from "@/components/onboarding/WelcomeTour";
import { PresenceHeartbeat } from "@/components/shell/PresenceHeartbeat";
import { LinkWatcher } from "@/components/shell/LinkWatcher";
import type { Lang } from "@/lib/lang/server";

type Props = {
  user: User;
  lang: Lang;
  role?: string;
  /** Who this member may edit: "all" for admins, else person ids (editors' close family). */
  editable?: EditableScope;
  /** Badge on "Members" (admins only): people waiting for review. */
  membersBadge?: number;
  /** An admin reset this member's PIN: gently ask for a new one. */
  mustChangePin?: boolean;
  children: React.ReactNode;
};

/** Signed-in frame: top bar, labelled side nav (≥768px), bottom tab bar (<768px). */
export function AppShell({ user, lang, role, editable, membersBadge, mustChangePin = false, children }: Props) {
  const isAdmin = role === "admin";
  // The menu names super editors (editors who may edit everyone) as such.
  const menuRole = role === "editor" && editable === "all" ? "super_editor" : role;
  return (
    <div className="flex min-h-svh flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:start-3 focus:top-3 focus:z-[60] focus:rounded-full focus:bg-[var(--primary)] focus:px-4 focus:py-2.5 focus:text-sm focus:font-semibold focus:text-[var(--primary-foreground)]"
      >
        {lang === "ar" ? "تخطَّ إلى المحتوى" : "Skip to content"}
      </a>
      <TopBar user={user} lang={lang} role={menuRole} />
      {mustChangePin ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-[#F6D3BC] bg-[#FFF4EC] px-4 py-2.5 text-sm text-[#9A3412]"
        >
          <span>
            {lang === "ar"
              ? "أعاد المشرف تعيين رمزك السري. اختر رمزًا جديدًا لا يعرفه غيرك."
              : "An admin gave you a temporary PIN. Choose a new one only you know."}
          </span>
          <Link href="/account/pin" className="inline-flex min-h-11 items-center font-semibold underline underline-offset-4">
            {lang === "ar" ? "اختر رمزًا جديدًا" : "Choose a new PIN"}
          </Link>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <Suspense fallback={<div aria-hidden className="hidden w-[236px] shrink-0 border-e border-[var(--border)] bg-[var(--card)] md:block" />}>
          <SideNav lang={lang} isAdmin={isAdmin} membersBadge={membersBadge} />
        </Suspense>
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 pb-[var(--tabbar-h)] focus:outline-none md:pb-0">
          <RoleProvider role={role} editable={editable} userId={user.id}>{children}</RoleProvider>
        </main>
      </div>
      <MobileTabBar lang={lang} user={user} role={menuRole} />
      <AddMenu lang={lang} role={role} />
      <PeopleSheet lang={lang} />
      <BirthdayNotice lang={lang} />
      <PresenceHeartbeat />
      <LinkWatcher lang={lang} />
      <Suspense fallback={null}>
        <WelcomeTour lang={lang} />
      </Suspense>
    </div>
  );
}
