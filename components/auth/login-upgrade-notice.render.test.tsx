import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

// The sign-in page's one-time "We've upgraded the site" notice, and the
// friendly wording of Better Auth errors.

vi.mock("next/image", () => ({ default: (props: { alt: string }) => <img alt={props.alt} /> }));
vi.mock("@/lib/actions/pin", () => ({
  forgetThisDeviceAction: async () => undefined,
  pinSignInAction: async () => ({ ok: false, code: "generic_signin", error: "x" }),
  pinDeviceSignInAction: async () => ({ ok: false, code: "generic_signin", error: "x" }),
  checkFamilyPinAction: async () => ({ ok: false, code: "failed", error: "x" }),
  checkJoinFirstNameAction: async () => ({ ok: false, code: "failed", error: "x" }),
  pinJoinAction: async () => ({ ok: false, code: "failed", error: "x" }),
}));
vi.mock("@/app/(auth)/login/actions", () => ({ ensureBootstrapUser: async () => ({ ok: false, error: "x" }) }));
vi.mock("@/lib/lang/client", () => ({ switchLanguage: () => undefined }));
vi.mock("@/lib/auth/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/client")>()),
  authClient: { signIn: { email: vi.fn(), magicLink: vi.fn() }, requestPasswordReset: vi.fn() },
}));

const { LoginClient, friendlyAuthError } = await import("./LoginClient");

const NOTICE = "We've upgraded the site. Please sign in again with your usual PIN or password.";

let container: HTMLDivElement;
let root: Root;

function render(showUpgradeNotice: boolean) {
  act(() => {
    root.render(<LoginClient member={null} staleDevice={false} showUpgradeNotice={showUpgradeNotice} />);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "bfft_upgraded=; Max-Age=0; Path=/";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("upgrade notice", () => {
  test("shows the notice, outside any aria-hidden region", () => {
    render(true);
    const text = Array.from(container.querySelectorAll("p")).find((p) => p.textContent === NOTICE);
    expect(text).toBeTruthy();
    expect(text!.closest("[aria-hidden='true']")).toBeNull();
    expect(text!.closest("main")).not.toBeNull();
    // Named by its own text, so screen readers announce what the region is.
    expect(text!.closest("section")?.getAttribute("aria-labelledby")).toBe(text!.id);
  });

  test("dismissing hides it and remembers that with the bfft_upgraded cookie", () => {
    render(true);
    const dismiss = container.querySelector<HTMLButtonElement>("button[aria-label='Dismiss this notice']");
    expect(dismiss).not.toBeNull();
    act(() => dismiss!.click());
    expect(container.textContent).not.toContain(NOTICE);
    expect(document.cookie).toContain("bfft_upgraded=1");
  });

  test("not shown once dismissed (the server passes showUpgradeNotice=false)", () => {
    render(false);
    expect(container.textContent).not.toContain(NOTICE);
  });
});

describe("friendly Better Auth errors", () => {
  test("rate limits, outages and wrong credentials get plain words", () => {
    expect(friendlyAuthError({ status: 429 })).toMatch(/Too many tries/);
    expect(friendlyAuthError({ status: 503 })).toMatch(/busy/);
    expect(friendlyAuthError({ code: "INVALID_EMAIL_OR_PASSWORD", status: 401 })).toMatch(/don't match/);
    expect(friendlyAuthError({ code: "INVALID_EMAIL_OR_PASSWORD" }, "ar")).toMatch(/غير متطابقين/);
  });

  test("raw server text is never shown", () => {
    expect(friendlyAuthError({ message: "relation \"user\" does not exist", status: 500 })).toBe("Something went wrong. Please try again.");
  });
});
