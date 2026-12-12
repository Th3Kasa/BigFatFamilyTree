"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { CircleUserRound, KeyRound, LogOut, Shield, Sparkles, UserCheck, type LucideIcon } from "lucide-react";
import { shell } from "@/lib/client/shell-store";
import type { User as SupabaseUser } from "@supabase/supabase-js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { avatarTone } from "@/lib/people/display";
import type { Lang } from "@/lib/lang/server";
import { hasRealEmail } from "@/lib/auth/pin-setup";
import { accountAvatar } from "@/lib/members/account-avatar";
import { useCurrentPerson } from "@/components/providers/current-person-provider";

interface UserMenuProps {
  user: SupabaseUser;
  role?: string;
  lang: Lang;
  /** "avatar" for the top bar, "tab" for the mobile bottom bar's "Me" tab. */
  variant?: "avatar" | "tab";
  active?: boolean;
}

const ROLE_LABELS: Record<string, { en: string; ar: string }> = {
  admin: { en: "Admin", ar: "مشرف" },
  super_editor: { en: "Super editor", ar: "محرّر رئيسي" },
  editor: { en: "Editor", ar: "محرّر" },
  viewer: { en: "Family member", ar: "فرد من العائلة" },
};

function UserAvatar({ user, size }: { user: SupabaseUser; size: "sm" | "md" }) {
  const { photo, initials } = accountAvatar(user, useCurrentPerson());
  const tone = avatarTone(user.id);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold",
        size === "md" ? "h-10 w-10 text-sm ring-2 ring-white shadow-[0_0_0_3px_var(--border-strong)]" : "h-6 w-6 text-[9px]",
      )}
      style={{ background: tone.bg, color: tone.fg }}
    >
      {photo ? (
        // eslint-disable-next-line @next/next/no-img-element -- tree photo or provider avatar URL of unknown size
        <img src={photo} alt="" className="h-full w-full object-cover" />
      ) : (
        <span aria-hidden>{initials}</span>
      )}
    </span>
  );
}

/** What the account menu shows, shared by the desktop dropdown and the phone sheet. */
function useAccountDetails(user: SupabaseUser, role: string | undefined, lang: Lang) {
  const t = (en: string, ar: string) => (lang === "ar" ? ar : en);
  // Accounts made with the family PIN have a PIN to change (app_metadata is server-set).
  const isPinAccount = user.app_metadata?.login === "pin";
  // Admins with a real email sign in by email only (src/lib/auth/pin-session.ts), so no PIN items.
  const emailOnly = role === "admin" && hasRealEmail(user.email);
  const roleLabel = role ? (lang === "ar" ? ROLE_LABELS[role]?.ar : ROLE_LABELS[role]?.en) ?? role : null;
  const accountName = isPinAccount
    ? ((user.user_metadata?.full_name as string | undefined) ?? (hasRealEmail(user.email) ? user.email : null) ?? t("Family member", "فرد من العائلة"))
    : user.email;
  return { t, isPinAccount, emailOnly, roleLabel, accountName };
}

export function UserMenu(props: UserMenuProps) {
  return props.variant === "tab" ? <AccountSheet {...props} /> : <AccountDropdown {...props} />;
}

const sheetRow =
  "flex min-h-12 w-full items-center gap-3 rounded-2xl px-4 text-start text-base font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] [&_svg]:size-5 [&_svg]:shrink-0";

function SheetLink({ href, icon: Icon, children }: { href: string; icon: LucideIcon; children: React.ReactNode }) {
  return (
    <li>
      <SheetClose asChild>
        <Link href={href} className={sheetRow}>
          <Icon aria-hidden />
          {children}
        </Link>
      </SheetClose>
    </li>
  );
}

/** The bottom bar's "Me" tab (phones only): the account menu as a bottom sheet with large rows. */
function AccountSheet({ user, role, lang, active = false }: UserMenuProps) {
  const { t, isPinAccount, emailOnly, roleLabel, accountName } = useAccountDetails(user, role, lang);
  const me = useCurrentPerson();
  const [open, setOpen] = useState(false);
  const signOutRef = useRef<HTMLFormElement>(null);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label={t("Me: your account", "أنا: حسابك")}
          className={cn(
            "flex min-h-11 min-w-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
            active || open ? "text-[var(--primary)]" : "text-[var(--muted-foreground)]",
          )}
        >
          <UserAvatar user={user} size="sm" />
          <span aria-hidden>{t("Me", "أنا")}</span>
        </button>
      </SheetTrigger>
      <SheetContent
        side="bottom"
        dir={lang === "ar" ? "rtl" : "ltr"}
        className="max-h-[85dvh] overflow-y-auto rounded-t-[24px] px-3 pt-5"
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="flex items-center gap-3 px-3 pb-3 pe-12">
          <UserAvatar user={user} size="md" />
          <div className="min-w-0">
            <SheetTitle className="truncate text-base">{accountName}</SheetTitle>
            <SheetDescription className={roleLabel ? undefined : "sr-only"}>
              {roleLabel ?? t("Your account", "حسابك")}
            </SheetDescription>
          </div>
        </div>
        <nav aria-label={t("Your account", "حسابك")}>
          <ul className="m-0 flex list-none flex-col gap-0.5 border-t border-[var(--border)] p-0 pt-2">
            {me && (
              <SheetLink href={`/person/${me.slug ?? me.id}`} icon={CircleUserRound}>
                {t("My profile", "ملفي الشخصي")}
              </SheetLink>
            )}
            {role === "admin" && (
              <>
                <SheetLink href="/admin/members" icon={UserCheck}>
                  {t("Members", "الأعضاء")}
                </SheetLink>
                <SheetLink href="/admin" icon={Shield}>
                  {t("Admin dashboard", "لوحة الإشراف")}
                </SheetLink>
              </>
            )}
            {isPinAccount && !emailOnly && (
              <SheetLink href="/account/pin" icon={KeyRound}>
                {t("Change my PIN", "غيّر رمزي السري")}
              </SheetLink>
            )}
            {!isPinAccount && !emailOnly && (
              <SheetLink href="/account/pin/setup" icon={KeyRound}>
                {t("Sign in with a PIN instead", "الدخول برمز سري بدلًا من ذلك")}
              </SheetLink>
            )}
            <li>
              <button
                type="button"
                className={sheetRow}
                onClick={() => {
                  setOpen(false);
                  shell.setTourOpen(true);
                }}
              >
                <Sparkles aria-hidden />
                {t("Replay the tour", "إعادة جولة الترحيب")}
              </button>
            </li>
            <li className="mt-1 border-t border-[var(--border)] pt-1">
              <button
                type="button"
                className={cn(sheetRow, "text-[var(--destructive)]")}
                onClick={() => signOutRef.current?.requestSubmit()}
              >
                <LogOut aria-hidden />
                {t("Sign out", "تسجيل الخروج")}
              </button>
            </li>
          </ul>
        </nav>
        <form ref={signOutRef} action="/auth/signout" method="post" hidden />
      </SheetContent>
    </Sheet>
  );
}

/** The top bar's avatar menu (tablet and desktop). */
function AccountDropdown({ user, role, lang }: UserMenuProps) {
  const { t, isPinAccount, emailOnly, roleLabel, accountName } = useAccountDetails(user, role, lang);
  const signOutRef = useRef<HTMLFormElement>(null);

  return (
    <DropdownMenu dir={lang === "ar" ? "rtl" : "ltr"}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("Your account", "حسابك")}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2"
        >
          <UserAvatar user={user} size="md" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="bottom" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <div className="flex items-center gap-3 py-1">
            <UserAvatar user={user} size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[var(--foreground)]">{accountName}</p>
              {roleLabel && <p className="text-xs text-[var(--muted-foreground)]">{roleLabel}</p>}
            </div>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {role === "admin" && (
          <>
            <DropdownMenuItem asChild>
              <Link href="/admin/members">
                <UserCheck />
                {t("Members", "الأعضاء")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/admin">
                <Shield />
                {t("Admin dashboard", "لوحة الإشراف")}
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {isPinAccount && !emailOnly && (
          <DropdownMenuItem asChild>
            <Link href="/account/pin">
              <KeyRound />
              {t("Change my PIN", "غيّر رمزي السري")}
            </Link>
          </DropdownMenuItem>
        )}
        {!isPinAccount && !emailOnly && (
          <DropdownMenuItem asChild>
            <Link href="/account/pin/setup">
              <KeyRound />
              {t("Sign in with a PIN instead", "الدخول برمز سري بدلًا من ذلك")}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => shell.setTourOpen(true)}>
          <Sparkles className="h-4 w-4" />
          {t("Replay the tour", "إعادة جولة الترحيب")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => signOutRef.current?.requestSubmit()}
          className="text-[var(--destructive)] focus:text-[var(--destructive)]"
        >
          <LogOut className="h-4 w-4" />
          {t("Sign out", "تسجيل الخروج")}
        </DropdownMenuItem>
      </DropdownMenuContent>
      <form ref={signOutRef} action="/auth/signout" method="post" hidden />
    </DropdownMenu>
  );
}
