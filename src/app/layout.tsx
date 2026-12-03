import type { Metadata, Viewport } from "next";
import { Inter, Fraunces, IBM_Plex_Sans_Arabic } from "next/font/google";
import "./globals.css";
import { getLang } from "@/lib/lang/server";
import { eq } from "drizzle-orm";
import { profiles } from "@/lib/db/schema";
import { firstOrNull, memberRead } from "@/lib/data/read";
import { getAccountUser } from "@/lib/auth/session";
import { CommandProvider } from "@/components/providers/command-provider";
import type { EditableScope } from "@/components/providers/role-provider";
import { fetchEditableScope } from "@/lib/people/edit-scope";
import { AppShell } from "@/components/shell/AppShell";
import { CurrentPersonProvider } from "@/components/providers/current-person-provider";
import { fetchCurrentPerson } from "@/lib/members/current-person";
import { countPendingMembers } from "@/lib/members/admin-data";
import { isApproved } from "@/lib/members/approval";
import { Toaster } from "@/components/ui/sonner";

const fontSans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
});

const fontDisplay = Fraunces({
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});

const fontArabic = IBM_Plex_Sans_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-arabic",
  display: "swap",
});

// Social-preview and icon URLs resolve against the real site, never localhost.
function siteBase(): URL {
  try {
    return new URL(process.env.NEXT_PUBLIC_APP_URL || "https://bigfatfamilytree.com.au");
  } catch {
    return new URL("https://bigfatfamilytree.com.au");
  }
}

export const metadata: Metadata = {
  metadataBase: siteBase(),
  title: "Big Fat Family Tree",
  description:
    "Our family tree, stories and photos in one friendly place, for every generation.",
  // Added to an iPhone's Home Screen, it opens full screen like an app.
  appleWebApp: { capable: true, title: "Big Fat Family", statusBarStyle: "default" },
};

// `cover` lets the page use the whole screen around the notch; the
// env(safe-area-inset-*) padding in the shell keeps content clear of it.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#FFFFFF",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const lang = await getLang();
  const user = await getAccountUser();
  const uid = user?.id;

  const profile = await memberRead(
    uid,
    "layout:profile",
    async (tx, me) =>
      firstOrNull(
        await tx
          .select({ role: profiles.role, approved_at: profiles.approved_at, pin_must_change: profiles.pin_must_change })
          .from(profiles)
          .where(eq(profiles.id, me))
          .limit(2),
      ),
    null,
  );
  const role = profile?.role ?? undefined;
  // Accounts still waiting for access get no app shell (every link would bounce
  // them back to /welcome). If the profile can't be read at all, show the shell:
  // RLS, not this chrome, is what protects the data.
  const approved = profile ? isApproved(profile) : true;
  const inApp = !!user && approved;

  // Each its own transaction as the member, in parallel; each helper keeps its
  // own "never throws" fallback, and a lost connection gives the same value.
  const [currentPerson, membersBadge, editable] = await Promise.all([
    inApp ? memberRead(uid, "layout:current-person", (tx, me) => fetchCurrentPerson(tx, me), null) : null,
    // Admins: how many people/suggestions are waiting, shown as a badge on "Members".
    user && role === "admin" ? memberRead(uid, "layout:members-badge", (tx) => countPendingMembers(tx), 0) : 0,
    // Who this member may edit (their close family), so editing controls show only where they work.
    inApp ? memberRead<EditableScope>(uid, "layout:editable", (tx) => fetchEditableScope(tx, role), []) : ([] as EditableScope),
  ]);

  // Members whose PIN an admin reset are asked (gently) to choose their own.
  // Only PIN accounts are checked; a failed read just hides the reminder.
  const mustChangePin = inApp && user.app_metadata?.login === "pin" && !!profile?.pin_must_change;

  return (
    <html
      lang={lang}
      dir={lang === "ar" ? "rtl" : "ltr"}
      className={`${fontSans.variable} ${fontDisplay.variable} ${fontArabic.variable}`}
    >
      <body className="antialiased">
        <CurrentPersonProvider person={currentPerson}>
        <CommandProvider lang={lang}>
          {user && approved ? (
            <AppShell user={user} lang={lang} role={role} editable={editable} membersBadge={membersBadge} mustChangePin={mustChangePin}>
              {children}
            </AppShell>
          ) : (
            children
          )}

          <Toaster
            position={lang === "ar" ? "bottom-left" : "bottom-right"}
            dir={lang === "ar" ? "rtl" : "ltr"}
            mobileOffset={{ bottom: "calc(var(--tabbar-h) + 12px)" }}
          />
        </CommandProvider>
        </CurrentPersonProvider>
      </body>
    </html>
  );
}
