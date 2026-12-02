import { describe, it, expect } from "vitest";
import { envSchema } from "@/lib/env";

const full = {
  DATABASE_URL: "postgresql://app_login:x@ep-test-pooler.ap-southeast-2.aws.neon.tech/neondb?sslmode=require",
  DATABASE_URL_SERVICE: "postgresql://app_service:x@ep-test-pooler.ap-southeast-2.aws.neon.tech/neondb?sslmode=require",
  BETTER_AUTH_SECRET: "a".repeat(48),
  BETTER_AUTH_URL: "http://localhost:3000",
  APP_HMAC_SECRET: "b".repeat(48),
  PIN_PEPPER_LEGACY: "legacy-service-role-key",
  R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
  R2_ACCESS_KEY_ID: "key-id",
  R2_SECRET_ACCESS_KEY: "secret",
  R2_BUCKET: "bfft-media",
  UPSTASH_REDIS_REST_URL: "https://example.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "redis-token",
  RESEND_API_KEY: "re_test",
  BOOTSTRAP_ADMIN_CREDENTIALS: "owner@example.com:hunter2",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
};

describe("env validation", () => {
  it("rejects when required vars are missing", () => {
    expect(envSchema.safeParse({}).success).toBe(false);
  });

  it("accepts a fully populated env", () => {
    expect(envSchema.safeParse(full).success).toBe(true);
  });

  it("no longer needs any Supabase variable", () => {
    const keys = Object.keys(envSchema.shape);
    expect(keys.some((k) => /SUPABASE/.test(k))).toBe(false);
  });

  it("DATABASE_URL_MIGRATE is optional: the running app never uses it", () => {
    expect(envSchema.safeParse({ ...full, DATABASE_URL_MIGRATE: undefined }).success).toBe(true);
  });

  it.each(["DATABASE_URL", "DATABASE_URL_SERVICE"])("%s must be a postgres URL", (key) => {
    expect(envSchema.safeParse({ ...full, [key]: "https://example.com" }).success).toBe(false);
    expect(envSchema.safeParse({ ...full, [key]: "" }).success).toBe(false);
  });

  it.each(["BETTER_AUTH_SECRET", "APP_HMAC_SECRET"])("%s must be at least 32 characters", (key) => {
    expect(envSchema.safeParse({ ...full, [key]: "short" }).success).toBe(false);
  });

  it.each(["RESEND_API_KEY", "PIN_PEPPER_LEGACY", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"])(
    "%s is required",
    (key) => {
      const rest: Record<string, unknown> = { ...full };
      delete rest[key];
      expect(envSchema.safeParse(rest).success).toBe(false);
    },
  );

  it("rejects a malformed R2 account id or bucket name", () => {
    expect(envSchema.safeParse({ ...full, R2_ACCOUNT_ID: "not-an-id" }).success).toBe(false);
    expect(envSchema.safeParse({ ...full, R2_BUCKET: "Bad_Bucket" }).success).toBe(false);
  });
});
