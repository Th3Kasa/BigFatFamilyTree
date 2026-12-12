import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/service";
import { account } from "@/lib/db/schema";

// The one place that writes a Better Auth credential row (provider
// "credential", accountId = userId, which is what signInEmail looks up). The
// hash is always produced by src/lib/auth/password.ts (scrypt); callers run this
// inside their own app_service transaction.

export const credentialOf = (userId: string) =>
  and(eq(account.userId, userId), eq(account.providerId, "credential"), eq(account.accountId, userId));

/** Set the account's password hash, creating the credential row if it has none. */
export async function writeCredentialHash(tx: Tx, userId: string, hash: string): Promise<void> {
  const updated = await tx
    .update(account)
    .set({ password: hash, updatedAt: new Date() })
    .where(credentialOf(userId))
    .returning({ id: account.id });
  if (updated.length === 0) {
    await tx.insert(account).values({ id: randomUUID(), userId, accountId: userId, providerId: "credential", password: hash });
  }
}
