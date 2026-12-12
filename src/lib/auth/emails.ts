import "server-only";
import { env } from "@/lib/env";
import { EMAIL_FROM } from "@/lib/notify/payloads";

// The three account emails Better Auth sends (sign-in link, password reset,
// invitation), sent through Resend. The copy and look are ported from the old
// Supabase templates (supabase/email-templates/{magic-link,reset-password,invite-user}.html).
//
// Unlike src/lib/notify (best-effort notifications), a failure here throws: the
// person is waiting for this email, so the sign-in form must say it failed.

export type AuthEmailKind = "magic-link" | "reset-password" | "invite";

export type AuthEmail = { subject: string; html: string; text: string };

const COPY: Record<
  AuthEmailKind,
  { subject: string; title: string; icon: string; heading: string; body: string[]; cta: string; expiry: string; footer: string }
> = {
  "magic-link": {
    subject: "Your sign-in link",
    title: "Your sign-in link — BigFatFamilyTree",
    icon: "✨",
    heading: "Your sign-in link",
    body: ["Click the button below to sign in to BigFatFamilyTree. No password needed — this link will log you in instantly."],
    cta: "Sign In to BigFatFamilyTree",
    expiry: "This link can only be used once and expires in 1 hour.",
    footer: "If you didn't request this sign-in link, you can safely ignore this email.",
  },
  "reset-password": {
    subject: "Reset your password",
    title: "Reset your password — BigFatFamilyTree",
    icon: "🔑",
    heading: "Reset your password",
    body: [
      "We received a request to reset the password for your BigFatFamilyTree account.",
      "Click the button below to choose a new password. This link can only be used once.",
    ],
    cta: "Reset My Password",
    expiry: "This link expires in 1 hour.",
    footer: "If you didn't request a password reset, no action is required.",
  },
  invite: {
    subject: "You've been invited to join a family tree",
    title: "You've been invited — BigFatFamilyTree",
    icon: "🌳",
    heading: "You've been invited to join a family tree",
    body: [
      "Someone has invited you to join BigFatFamilyTree — a place where families discover, connect, and preserve their shared history across generations.",
      "Create your account to view your family tree and start adding your own branch.",
    ],
    cta: "Accept Invitation",
    expiry: "This invitation expires in 24 hours.",
    footer: "If you didn't expect this invitation, you can safely ignore this email.",
  },
};

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Only absolute http(s) links are ever put in an email. */
function assertSafeUrl(url: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("auth email link must be http(s)");
  return parsed.toString();
}

/** Pure: build the email (exported for tests). `siteUrl` is where the logo is served from. */
export function renderAuthEmail(kind: AuthEmailKind, link: string, siteUrl: string): AuthEmail {
  const c = COPY[kind];
  const url = escapeHtml(assertSafeUrl(link));
  const site = escapeHtml(assertSafeUrl(siteUrl).replace(/\/+$/, ""));
  const paragraphs = c.body
    .map((p, i) => {
      const margin = i === c.body.length - 1 ? "0 0 28px" : "0 0 16px";
      return `<p style="margin:${margin};font-size:15px;line-height:1.65;color:#7A5A4A;">${escapeHtml(p)}</p>`;
    })
    .join("\n");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(c.title)}</title>
</head>
<body style="margin:0;padding:0;background:#FAF8F4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#FAF8F4;">
    <tr>
      <td align="center" style="padding:48px 16px 56px;">
        <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="max-width:560px;background:#ffffff;border-radius:14px;border:1px solid #EAE0D5;overflow:hidden;box-shadow:0 2px 12px rgba(45,24,16,0.07);">
          <tr>
            <td style="background:#4D1412;padding:22px 40px;text-align:center;">
              <img src="${site}/logo.png" alt="BigFatFamilyTree" height="34" style="display:block;margin:0 auto;max-width:200px;">
            </td>
          </tr>
          <tr>
            <td style="height:3px;background:linear-gradient(90deg,#C4622A,#4D1412);font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:44px 44px 36px;text-align:center;">
              <div style="width:60px;height:60px;background:#FDF5F0;border:1.5px solid #EAE0D5;border-radius:50%;margin:0 auto 24px;line-height:60px;font-size:28px;">${c.icon}</div>
              <h1 style="margin:0 0 14px;font-size:26px;font-weight:700;color:#2D1810;letter-spacing:-0.4px;line-height:1.2;">${escapeHtml(c.heading)}</h1>
              ${paragraphs}
              <table cellpadding="0" cellspacing="0" role="presentation" style="margin:0 auto;">
                <tr>
                  <td style="border-radius:9px;background:#4D1412;box-shadow:0 2px 8px rgba(77,20,18,0.30);">
                    <a href="${url}" style="display:block;padding:15px 36px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;letter-spacing:0.1px;border-radius:9px;">${escapeHtml(c.cta)}</a>
                  </td>
                </tr>
              </table>
              <p style="margin:20px 0 0;font-size:12px;color:#A08878;">${escapeHtml(c.expiry)}</p>
              <hr style="border:none;border-top:1px solid #EAE0D5;margin:28px 0 20px;">
              <p style="margin:0;font-size:12px;color:#A08878;line-height:1.6;">
                Button not working? Copy and paste this link into your browser:<br>
                <a href="${url}" style="color:#C4622A;text-decoration:none;word-break:break-all;font-size:11px;">${url}</a>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 44px 28px;text-align:center;">
              <div style="background:#FDF5F0;border:1px solid #EAE0D5;border-radius:8px;padding:12px 16px;">
                <p style="margin:0;font-size:12px;color:#7A5A4A;line-height:1.5;">🔒 <strong>Security tip:</strong> BigFatFamilyTree will never ask for your password via email. If you didn't request this, ignore it — your account is safe.</p>
              </div>
            </td>
          </tr>
          <tr>
            <td style="background:#FAF8F4;border-top:1px solid #EAE0D5;padding:20px 44px;text-align:center;">
              <p style="margin:0;font-size:12px;font-weight:600;color:#4D1412;letter-spacing:0.2px;">BigFatFamilyTree</p>
              <p style="margin:5px 0 0;font-size:11px;color:#A08878;">Preserving family stories for generations to come.</p>
              <p style="margin:10px 0 0;font-size:11px;color:#B8A090;">${escapeHtml(c.footer)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [c.heading, "", ...c.body, "", `${c.cta}: ${assertSafeUrl(link)}`, "", c.expiry, c.footer].join("\n");
  return { subject: c.subject, html, text };
}

/** Where the logo is served from (the public site address). */
export function siteUrl(): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, "");
  return env().BETTER_AUTH_URL.replace(/\/+$/, "");
}

/** Send one account email through Resend. Throws if it could not be handed over. */
export async function sendAuthEmail(to: string, kind: AuthEmailKind, link: string): Promise<void> {
  const email = renderAuthEmail(kind, link, siteUrl());
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env().RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject: email.subject, html: email.html, text: email.text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    // Status only: the response body could echo the address.
    throw new Error(`Resend refused the ${kind} email (HTTP ${res.status})`);
  }
}
