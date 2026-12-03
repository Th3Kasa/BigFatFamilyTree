"use server";

import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { withService } from "@/lib/db/service";
import { user } from "@/lib/db/schema";
import { hashPassword } from "@/lib/auth/password";
import { writeCredentialHash } from "@/lib/auth/credentials";
import { isBootstrapAdmin, bootstrapPasswordFor } from "@/lib/auth/bootstrap";
import { BOOTSTRAP_FAILED, countAdmins, promoteIfNoAdmins } from "@/lib/auth/bootstrap-admin";
import { errorMessage } from "@/lib/db/errors";

// Every failure, whatever the cause (unknown email, admins already exist,
// database error), returns this same result.
export type EnsureBootstrapResult = { ok: true } | { ok: false; error: string };

const FAILED = { ok: false, error: BOOTSTRAP_FAILED } as const;

// Creates the FIRST admin of a fresh install, and nothing else. When any admin
// already exists this is a no-op that fails generically, so the bootstrap
// credentials can never re-promote an account or reset a password on a later
// sign-in. The account is an ordinary email account (Better Auth user +
// credential + profile); the sign-in itself is the normal email form.
export async function ensureBootstrapUser(
  rawEmail: string,
): Promise<EnsureBootstrapResult> {
  const email = (typeof rawEmail === "string" ? rawEmail : "").toLowerCase().trim();
  if (!isBootstrapAdmin(email)) return FAILED;

  try {
    if ((await countAdmins()) !== 0) return FAILED;

    const password = bootstrapPasswordFor(email);
    const hash = password ? await hashPassword(password) : null;
    const userId = await withService(null, async (tx) => {
      // An earlier attempt may have created the account already (emails are stored lower-case).
      const [existing] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, email))
        .limit(1);
      const id = existing?.id ?? randomUUID();
      if (!existing) {
        await tx.insert(user).values({ id, name: email.split("@")[0] ?? email, email, emailVerified: true });
        await tx.execute(
          sql`select public.create_member_profile(${id}::uuid, ${email}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null}, ${null})`,
        );
      }
      if (hash) await writeCredentialHash(tx, id, hash);
      return id;
    });

    return (await promoteIfNoAdmins(userId)) ? { ok: true } : FAILED;
  } catch (e) {
    console.error("[bootstrap] failed:", errorMessage(e));
    return FAILED;
  }
}
