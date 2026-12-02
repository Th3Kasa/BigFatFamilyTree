import { describe, expect, it } from "vitest";
import { renderAuthEmail } from "./emails";

const SITE = "https://www.bigfatfamilytree.com.au";

describe("account emails", () => {
  it("carries the old Supabase copy and the link (escaped) for each kind", () => {
    const link = "https://www.bigfatfamilytree.com.au/api/auth/magic-link/verify?token=abc&callbackURL=%2F";
    const m = renderAuthEmail("magic-link", link, SITE);
    expect(m.subject).toBe("Your sign-in link");
    expect(m.html).toContain("Sign In to BigFatFamilyTree");
    expect(m.html).toContain("token=abc&amp;callbackURL=%2F");
    expect(m.html).not.toContain("token=abc&callbackURL");
    expect(m.text).toContain(link);

    const r = renderAuthEmail("reset-password", link, SITE);
    expect(r.subject).toBe("Reset your password");
    expect(r.html).toContain("Reset My Password");
    expect(r.html).toContain("This link expires in 1 hour.");

    const i = renderAuthEmail("invite", link, SITE);
    expect(i.html).toContain("Accept Invitation");
    expect(i.html).toContain("This invitation expires in 24 hours.");
  });

  it("refuses links that are not http(s)", () => {
    expect(() => renderAuthEmail("magic-link", "javascript:alert(1)", SITE)).toThrow();
    expect(() => renderAuthEmail("magic-link", "not a url", SITE)).toThrow();
  });

  it("escapes markup in the link", () => {
    const m = renderAuthEmail("magic-link", 'https://x.test/a?b="><script>', SITE);
    expect(m.html).not.toContain("<script>");
  });
});
