// The signed-in account as the app shell (TopBar, UserMenu, MobileTabBar)
// sees it. Client-safe: no secrets, built on the server by
// src/lib/auth/session.ts getAccountUser().
//
// The two nested objects keep the key names the shell read from Supabase's
// User, so the components did not have to change: `app_metadata.login` is the
// profile's login_method (server-set; members cannot change it) and
// `user_metadata.full_name` the profile's full name.

export type AccountUser = {
  id: string;
  email: string;
  app_metadata: { login?: "pin" | "email" };
  user_metadata: { full_name?: string | null };
};

export function toAccountUser(
  user: { id: string; email: string },
  profile: { login_method?: string | null; full_name?: string | null } | null | undefined,
): AccountUser {
  const login = profile?.login_method === "pin" ? "pin" : profile?.login_method === "email" ? "email" : undefined;
  const fullName = profile?.full_name?.trim();
  return {
    id: user.id,
    email: user.email,
    app_metadata: login ? { login } : {},
    user_metadata: fullName ? { full_name: fullName } : {},
  };
}
