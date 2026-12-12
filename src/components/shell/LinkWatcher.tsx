"use client";

import { useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { toast } from "sonner";
import { useCurrentPerson } from "@/components/providers/current-person-provider";
import { fetchMyStatus } from "@/lib/client/me-status";
import { LINK_WATCH_POLL_MS } from "@/lib/members/status-poll";
import { useVisiblePoll } from "@/lib/client/use-visible-poll";
import type { Lang } from "@/lib/lang/server";

/**
 * For members already inside the app whose account isn't linked to their
 * person yet: checks every 30 seconds (visible tab only) whether an admin has
 * linked them, then refreshes the page once, says so, and stops for good.
 * /welcome runs its own check, so this stays quiet there. Renders nothing.
 */
export function LinkWatcher({ lang }: { lang: Lang }) {
  const me = useCurrentPerson();
  const pathname = usePathname();
  const router = useRouter();
  const [done, setDone] = useState(false);
  const inFlight = useRef(false);

  const active = me === null && !done && !pathname.startsWith("/welcome");

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const status = await fetchMyStatus();
      if (!status?.linked) return;
      setDone(true);
      router.refresh();
      toast.success(lang === "ar" ? "تمت إضافتك إلى الشجرة" : "You've been added to the tree");
    } finally {
      inFlight.current = false;
    }
  }

  useVisiblePoll(() => void check(), LINK_WATCH_POLL_MS, active);
  return null;
}
