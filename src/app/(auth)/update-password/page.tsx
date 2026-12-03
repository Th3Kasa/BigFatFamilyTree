"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { authClient, type AuthClientError } from "@/lib/auth/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { passwordPageRedirect, setMyPassword, type SetPasswordResult } from "./actions";

const MIN = 8;
const MAX = 128;

// Two ways in:
//  * a reset or invitation link: Better Auth checks the token at
//    /api/auth/reset-password/<token> and lands here with ?token=... (or
//    ?error=INVALID_TOKEN). The password is set with that token; the visitor
//    then signs in with it.
//  * signed in (an admin who signs in by magic link): the password is set by a
//    server action that needs a recent sign-in.
// A PIN account never gets an email password here: its signed-in visit goes to
// "Change my PIN", and Better Auth refuses its reset tokens (PIN_ACCOUNT).

type Mode = { kind: "token"; token: string } | { kind: "session" } | { kind: "bad-link" };

function readMode(): Mode {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token");
  if (params.get("error")) return { kind: "bad-link" };
  if (token && /^[A-Za-z0-9_-]{8,256}$/.test(token)) return { kind: "token", token };
  return { kind: "session" };
}

function tokenError(error: AuthClientError): string {
  if (error.code === "PIN_ACCOUNT") return "This account signs in with a PIN, so it has no password to set. Sign in with your PIN instead.";
  if (error.code === "INVALID_TOKEN") return "This link has expired or was already used. Ask for a new one from the sign-in page.";
  if (error.code === "PASSWORD_TOO_SHORT") return `Password must be at least ${MIN} characters.`;
  if (error.code === "PASSWORD_TOO_LONG") return `Password must be at most ${MAX} characters.`;
  if (error.status === 429) return "Too many tries just now. Please wait a minute and try again.";
  if (error.status === 503) return "Sign-in is busy. Please try again shortly.";
  return "Couldn't update the password. Please try again.";
}

function sessionError(result: Exclude<SetPasswordResult, { ok: true }>): string {
  switch (result.code) {
    case "not_signed_in":
      return "Your sign-in has ended. Use “Forgot your password?” on the sign-in page to get a reset link.";
    case "pin_account":
      return "This account signs in with a PIN, so it has no password to set.";
    case "stale_session":
      return "For your security, sign in again (an email sign-in link works), then set your password.";
    case "invalid":
      return `Password must be ${MIN} to ${MAX} characters.`;
    case "too_many":
      return "Too many tries just now. Please wait a minute and try again.";
    case "busy":
      return "Password changes are paused for a moment. Please try again shortly.";
    default:
      return "Couldn't update the password. Please try again.";
  }
}

export default function UpdatePasswordPage() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [mode, setMode] = useState<Mode | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | "signed-in" | "sign-in-next">(null);

  useEffect(() => {
    const m = readMode();
    setMode(m);
    if (m.kind !== "session") return;
    // A PIN account signs in with its PIN; send it to "Change my PIN".
    passwordPageRedirect()
      .then((to) => {
        if (to) router.replace(to);
      })
      .catch(() => {});
  }, [router]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!mode || mode.kind === "bad-link") return;

    if (password.length < MIN) {
      setError(`Password must be at least ${MIN} characters.`);
      return;
    }
    if (password.length > MAX) {
      setError(`Password must be at most ${MAX} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }

    startTransition(async () => {
      if (mode.kind === "token") {
        const { error: resetErr } = await authClient.resetPassword({ newPassword: password, token: mode.token });
        if (resetErr) {
          setError(tokenError(resetErr));
          return;
        }
        // The token is spent; drop it from the address bar and history.
        window.history.replaceState(null, "", "/update-password");
        setDone("sign-in-next");
        setTimeout(() => router.push("/login"), 2500);
        return;
      }
      const result = await setMyPassword(password);
      if (!result.ok) {
        if (result.code === "pin_account") {
          router.replace("/account/pin");
          return;
        }
        setError(sessionError(result));
        return;
      }
      setDone("signed-in");
      setTimeout(() => router.push("/"), 2000);
    });
  }

  const description = done
    ? done === "sign-in-next"
      ? "Password saved. Sign in with your email and new password."
      : "Password updated! Redirecting…"
    : mode?.kind === "bad-link"
      ? "This link has expired or was already used."
      : "Choose a strong password for your account.";

  return (
    <div className="min-h-dvh flex items-center justify-center p-4 bg-[var(--background)]">
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center pb-2">
          <CardTitle className="text-xl">Set new password</CardTitle>
          <CardDescription aria-live="polite">{description}</CardDescription>
        </CardHeader>
        <CardContent>
          {done ? (
            <p className="text-center text-sm text-[var(--muted-foreground)]">
              {done === "sign-in-next" ? (
                <Link href="/login" className="font-semibold text-[var(--primary)] underline-offset-4 hover:underline">
                  Go to sign in
                </Link>
              ) : (
                "You will be redirected shortly."
              )}
            </p>
          ) : mode?.kind === "bad-link" ? (
            <p className="text-center text-sm text-[var(--muted-foreground)]">
              Ask for a new one with “Forgot your password?” on the{" "}
              <Link href="/login" className="font-semibold text-[var(--primary)] underline-offset-4 hover:underline">
                sign-in page
              </Link>
              .
            </p>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              {error && (
                <p
                  role="alert"
                  className="text-sm text-[var(--destructive)] bg-[var(--destructive)]/5 border border-[var(--destructive)]/20 rounded-lg px-3 py-2"
                >
                  {error}
                </p>
              )}
              <div className="space-y-1.5">
                <label htmlFor="new-password" className="block text-sm font-medium text-[var(--foreground)]">
                  New password
                </label>
                <input
                  id="new-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={MIN}
                  maxLength={MAX}
                  autoComplete="new-password"
                  className="w-full border border-[var(--border)] rounded-lg px-3 py-2 min-h-11 text-base md:text-sm bg-[var(--card)] text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/40"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="confirm-password" className="block text-sm font-medium text-[var(--foreground)]">
                  Confirm password
                </label>
                <input
                  id="confirm-password"
                  type="password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  required
                  maxLength={MAX}
                  autoComplete="new-password"
                  className="w-full border border-[var(--border)] rounded-lg px-3 py-2 min-h-11 text-base md:text-sm bg-[var(--card)] text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/40"
                />
              </div>
              <Button type="submit" className="w-full" disabled={isPending || !mode}>
                {isPending ? (
                  <>
                    <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin me-2" />
                    Saving…
                  </>
                ) : (
                  "Update password"
                )}
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
