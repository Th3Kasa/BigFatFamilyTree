import Link from "next/link";
import Image from "next/image";
import type { AccountUser as User } from "@/lib/auth/account-user";
import { ExportTreeButton } from "@/components/shell/ExportTreeButton";
import { UserMenu } from "@/components/shell/UserMenu";
import { LanguageToggle } from "@/components/shell/LanguageToggle";
import { AddButton } from "@/components/shell/AddButton";
import { SearchBar } from "@/components/ui/search-bar";
import type { Lang } from "@/lib/lang/server";

interface TopBarProps {
  /** null renders the signed-out bar: logo, language and "Sign in". */
  user: User | null;
  lang: Lang;
  role?: string;
}

function Brand({ lang }: { lang: Lang }) {
  return (
    <Link
      href="/"
      aria-label={lang === "ar" ? "Big Fat Family، الصفحة الرئيسية" : "Big Fat Family, home"}
      className="flex shrink-0 items-center gap-2.5 rounded-full text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
    >
      <Image src="/logo-mark.png" alt="" width={36} height={36} className="h-9 w-9 rounded-full" priority />
      <span lang="en" dir="ltr" className="whitespace-nowrap font-[family-name:var(--font-display)] text-[17px] font-bold tracking-tight sm:text-[19px]">
        Big Fat Family
      </span>
    </Link>
  );
}

export function TopBar({ user, lang, role }: TopBarProps) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);

  if (!user) {
    return (
      <header className="sticky top-0 z-40 flex h-[var(--topbar-h)] items-center gap-3 border-b border-[var(--border)] bg-[var(--card)] px-3 pt-[env(safe-area-inset-top,0px)] sm:px-5">
        <Brand lang={lang} />
        <div className="ms-auto flex items-center gap-2">
          <LanguageToggle lang={lang} />
          <Link
            href="/login"
            className="inline-flex h-11 items-center rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
          >
            {t("Sign in", "تسجيل الدخول")}
          </Link>
        </div>
      </header>
    );
  }

  return (
    // The safe-area padding keeps it below the notch when the app runs from the Home Screen; hidden in full screen.
    <header data-immersive-hide className="sticky top-0 z-40 flex h-[var(--topbar-h)] items-center gap-2 border-b border-[var(--border)] bg-[var(--card)] px-3 pt-[env(safe-area-inset-top,0px)] sm:gap-4 sm:px-5">
      <Brand lang={lang} />

      {/* Desktop search pill; on phones the bottom bar's "Search" tab takes over */}
      <div className="hidden min-w-0 flex-1 justify-center md:flex">
        <SearchBar lang={lang} />
      </div>

      <div className="ms-auto flex shrink-0 items-center gap-2 md:ms-0">
        <ExportTreeButton lang={lang} />
        <AddButton lang={lang} className="hidden md:inline-flex" />
        <LanguageToggle lang={lang} compact className="sm:hidden" />
        <LanguageToggle lang={lang} className="hidden sm:inline-flex" />
        <div className="hidden md:block">
          <UserMenu user={user} role={role} lang={lang} />
        </div>
      </div>
    </header>
  );
}
