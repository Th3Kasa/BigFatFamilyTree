import type { Metadata, Viewport } from "next";
import { Inter, Fraunces, IBM_Plex_Sans_Arabic } from "next/font/google";
import "./globals.css";
import { getLang } from "@/lib/lang/server";
import { createClient } from "@/lib/supabase/server";
import { getAccountUser } from "@/lib/auth/session";
import { CommandProvider } from "@/components/providers/command-provider";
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

export const metadata: Metadata = {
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
  const supabase = await createClient();
  const user = await getAccountUser();

  const { data: profile } = user
    ? await supabase.from("profiles").select("role, approved_at").eq("id", user.id).single()
    : { data: null };
  const role = profile?.role ?? undefined;
  // Accounts still waiting for access get no app shell (every link would bounce
  // them back to /welcome). If the profile can't be read at all, show the shell:
  // RLS, not this chrome, is what protects the data.
  const approved = profile ? isApproved(profile) : true;
  const currentPerson = user && approved ? await fetchCurrentPerson(supabase, user.id) : null;
  // Admins: how many people/suggestions are waiting, shown as a badge on "Members".
  const membersBadge = user && role === "admin" ? await countPendingMembers(supabase) : 0;
  // Who this member may edit (their close family), so editing controls show only where they work.
  const editable = user && approved ? await fetchEditableScope(supabase, role) : [];

  // Members whose PIN an admin reset are asked (gently) to choose their own.
  // Only PIN accounts are checked; a failed read just hides the reminder.
  let mustChangePin = false;
  if (user && approved && user.app_metadata?.login === "pin") {
    const { data: pinRow } = await supabase.from("profiles").select("pin_must_change").eq("id", user.id).maybeSingle();
    mustChangePin = !!pinRow?.pin_must_change;
  }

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
