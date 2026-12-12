// Drizzle schema for the Neon database.
//
// Written from supabase/migrations/*.sql plus the live columns recorded in the
// old generated types (e.g. people.slug, which no migration file creates), then
// reconciled column by column with drizzle/schema.ts, the `drizzle-kit pull` of
// the migrated rehearsal branch (2026-12-02): every table the app reads or
// writes is here with the same names, types, nullability and defaults as the
// live database. Keep it that way: Drizzle lists every column defined here
// when a query selects a whole table, so a column the database lacks breaks
// those queries.
//
// What Drizzle does NOT own: row-level security policies, SQL functions,
// triggers and the person_groups materialized view. Those were restored from
// Supabase and are maintained as SQL (db/bootstrap/*, and SQL migrations).
//
// Property names are the column names (snake_case) on purpose: rows read
// through Drizzle have exactly the shape the app used with supabase-js.
// The Better Auth tables are the exception: Better Auth addresses fields by its
// own camelCase names, mapped here to snake_case columns.

import { sql, type SQL } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { toIsoTimestampNotNull } from "./timestamps";

/** timestamptz read as the ISO string PostgREST used to return (see src/lib/db/timestamps.ts). */
const timestamptz = customType<{ data: string; driverData: string }>({
  dataType() {
    return "timestamp with time zone";
  },
  fromDriver(value) {
    return toIsoTimestampNotNull(value);
  },
  toDriver(value) {
    return value;
  },
});

/** Default `auth.uid()` (the request.user_id shim from db/bootstrap/pre/03_auth_shim.sql). */
const authUid: SQL = sql`auth.uid()`;

// ── enums ────────────────────────────────────────────────────────────────────

export const userRole = pgEnum("user_role", ["admin", "editor", "viewer"]);
export const genderType = pgEnum("gender_type", ["m", "f", "unknown"]);
export const eventType = pgEnum("event_type", [
  "birth",
  "death",
  "marriage",
  "divorce",
  "engagement",
  "migration",
  "education",
  "notable_story",
  "custom",
]);
export const datePrecisionType = pgEnum("date_precision_type", ["exact", "year", "decade", "before", "after", "around"]);
export const eventSourceType = pgEnum("event_source_type", ["grandma_transcript", "family_contribution", "document", "admin"]);
export const relationshipType = pgEnum("relationship_type", ["spouse", "adopted_by", "raised_by", "godparent"]);
export const relationshipStatusType = pgEnum("relationship_status_type", ["current", "divorced", "widowed"]);
export const proposalStatusType = pgEnum("proposal_status_type", ["pending", "approved", "rejected"]);
export const linkRequestStatus = pgEnum("link_request_status", ["pending", "approved", "declined", "cancelled"]);
export const relativeSuggestionStatus = pgEnum("relative_suggestion_status", [
  "pending",
  "added",
  "already_in_tree",
  "dismissed",
]);

// ── Better Auth (public."user", session, account, verification) ─────────────
// uuid ids (auth.ts generates them with crypto.randomUUID()); imported users keep
// their Supabase ids. The authenticated/anon roles have NO privileges on these four tables.

export const user = pgTable("user", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  // Not a Better Auth field: the last sign-in carried over from Supabase, shown
  // to admins by admin_member_auth_status() together with the newest session.
  lastSignInAt: timestamp("last_sign_in_at", { withTimezone: true, mode: "date" }),
});

export const session = pgTable(
  "session",
  {
    id: uuid("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // How this session was started ("password", "magic_link", "pin", "reset").
    // Replaces Supabase's JWT `amr` claim for the "recent email link" checks.
    authMethod: text("auth_method"),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: uuid("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true, mode: "date" }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true, mode: "date" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    index("account_user_id_idx").on(t.userId),
    uniqueIndex("account_provider_account_uidx").on(t.providerId, t.accountId),
  ],
);

export const verification = pgTable(
  "verification",
  {
    id: uuid("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

// ── people & family data ────────────────────────────────────────────────────

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug"),
    given_ar: text("given_ar"),
    given_en: text("given_en"),
    father_name_ar: text("father_name_ar"),
    father_name_en: text("father_name_en"),
    grandfather_name_ar: text("grandfather_name_ar"),
    grandfather_name_en: text("grandfather_name_en"),
    great_grandfather_name_ar: text("great_grandfather_name_ar"),
    great_grandfather_name_en: text("great_grandfather_name_en"),
    family_name_ar: text("family_name_ar"),
    family_name_en: text("family_name_en"),
    gender: genderType("gender").notNull().default("unknown"),
    father_id: uuid("father_id").references((): AnyPgColumn => people.id),
    mother_id: uuid("mother_id").references((): AnyPgColumn => people.id),
    is_placeholder: boolean("is_placeholder").notNull().default(false),
    photo_url: text("photo_url"),
    notes_ar: text("notes_ar"),
    notes_en: text("notes_en"),
    deleted_at: timestamptz("deleted_at"),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
    pos_x: doublePrecision("pos_x"),
    pos_y: doublePrecision("pos_y"),
    birth_date: text("birth_date"),
    death_date: text("death_date"),
    birth_order: integer("birth_order"),
    created_by: uuid("created_by")
      .references(() => user.id, { onDelete: "set null" })
      .default(authUid),
  },
  (t) => [
    index("people_created_by_idx")
      .on(t.created_by)
      .where(sql`${t.created_by} is not null`),
    check("people_birth_order_range", sql`${t.birth_order} is null or ${t.birth_order} between 1 and 1000`),
  ],
);

export const profiles = pgTable(
  "profiles",
  {
    id: uuid("id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    display_name: text("display_name"),
    role: userRole("role").notNull().default("editor"),
    invited_by: uuid("invited_by").references((): AnyPgColumn => profiles.id, { onDelete: "set null" }),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    canvas_viewport: jsonb("canvas_viewport"),
    full_name: text("full_name"),
    date_of_birth: date("date_of_birth", { mode: "string" }),
    email: text("email"),
    person_id: uuid("person_id")
      .unique()
      .references(() => people.id, { onDelete: "set null" }),
    approved_at: timestamptz("approved_at"),
    approved_by: uuid("approved_by").references((): AnyPgColumn => profiles.id, { onDelete: "set null" }),
    onboarded_at: timestamptz("onboarded_at"),
    checklist_dismissed_at: timestamptz("checklist_dismissed_at"),
    is_super_admin: boolean("is_super_admin").notNull().default(false),
    first_name: text("first_name"),
    last_name: text("last_name"),
    login_method: text("login_method").notNull().default("email"),
    name_key: text("name_key"),
    pin_must_change: boolean("pin_must_change").notNull().default(false),
    is_super_editor: boolean("is_super_editor").notNull().default(false),
  },
  (t) => [
    check("profiles_date_of_birth_min", sql`${t.date_of_birth} is null or ${t.date_of_birth} >= date '1900-01-01'`),
    check("profiles_super_admin_is_admin", sql`not ${t.is_super_admin} or ${t.role} = 'admin'`),
    check("profiles_login_method_check", sql`${t.login_method} in ('email', 'pin')`),
    check("profiles_pin_identity_check", sql`${t.login_method} <> 'pin' or ${t.name_key} is not null`),
    uniqueIndex("profiles_pin_identity_uidx")
      .on(t.name_key, t.date_of_birth)
      .where(sql`${t.login_method} = 'pin'`),
    uniqueIndex("profiles_pin_identity_nobirthday_uidx")
      .on(t.name_key)
      .where(sql`${t.login_method} = 'pin' and ${t.date_of_birth} is null`),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actor_id: uuid("actor_id").references(() => profiles.id, { onDelete: "set null" }),
    table_name: text("table_name").notNull(),
    row_id: uuid("row_id"),
    operation: text("operation").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
  },
  (t) => [check("audit_log_operation_check", sql`${t.operation} in ('insert', 'update', 'delete')`)],
);

export const settings = pgTable(
  "settings",
  {
    id: integer("id").primaryKey(),
    focal_person_id: uuid("focal_person_id"),
    updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
  },
  (t) => [check("settings_id_check", sql`${t.id} = 1`)],
);

export const transcripts = pgTable("transcripts", {
  id: uuid("id").primaryKey().defaultRandom(),
  audio_url: text("audio_url").notNull(),
  raw_text_ar: text("raw_text_ar"),
  segments: jsonb("segments"),
  recorded_at: date("recorded_at", { mode: "string" }),
  recorded_with: uuid("recorded_with").references(() => people.id),
  uploaded_by: uuid("uploaded_by").references(() => profiles.id, { onDelete: "set null" }),
  created_at: timestamptz("created_at").notNull().default(sql`now()`),
});

export const events = pgTable("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  person_id: uuid("person_id")
    .notNull()
    .references(() => people.id, { onDelete: "cascade" }),
  type: eventType("type").notNull(),
  custom_label: text("custom_label"),
  date_value: date("date_value", { mode: "string" }),
  date_precision: datePrecisionType("date_precision").notNull().default("exact"),
  location: text("location"),
  story_ar: text("story_ar"),
  story_en: text("story_en"),
  audio_url: text("audio_url"),
  source_transcript_id: uuid("source_transcript_id").references(() => transcripts.id),
  source_type: eventSourceType("source_type").notNull().default("admin"),
  contributed_by: uuid("contributed_by").references(() => profiles.id, { onDelete: "set null" }),
  created_at: timestamptz("created_at").notNull().default(sql`now()`),
  updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
});

export const relationships = pgTable(
  "relationships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: relationshipType("type").notNull(),
    person_a_id: uuid("person_a_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    person_b_id: uuid("person_b_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    start_date: date("start_date", { mode: "string" }),
    end_date: date("end_date", { mode: "string" }),
    status: relationshipStatusType("status").notNull().default("current"),
    order_index: integer("order_index").notNull().default(1),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
  },
  (t) => [check("relationships_different_people", sql`${t.person_a_id} != ${t.person_b_id}`)],
);

export const extractionProposals = pgTable("extraction_proposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  transcript_id: uuid("transcript_id")
    .notNull()
    .references(() => transcripts.id, { onDelete: "cascade" }),
  proposed_changes: jsonb("proposed_changes").notNull().default(sql`'[]'::jsonb`),
  confidence_notes: jsonb("confidence_notes").notNull().default(sql`'[]'::jsonb`),
  status: proposalStatusType("status").notNull().default("pending"),
  reviewed_by: uuid("reviewed_by").references(() => profiles.id, { onDelete: "set null" }),
  reviewed_at: timestamptz("reviewed_at"),
  created_at: timestamptz("created_at").notNull().default(sql`now()`),
});

// ── member accounts ─────────────────────────────────────────────────────────

export const linkRequests = pgTable(
  "link_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    profile_id: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    person_id: uuid("person_id").references(() => people.id, { onDelete: "set null" }),
    parents_note: text("parents_note"),
    status: linkRequestStatus("status").notNull().default("pending"),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    reviewed_by: uuid("reviewed_by").references(() => profiles.id, { onDelete: "set null" }),
    reviewed_at: timestamptz("reviewed_at"),
  },
  (t) => [
    uniqueIndex("link_requests_one_pending_per_profile")
      .on(t.profile_id)
      .where(sql`${t.status} = 'pending'`),
    index("link_requests_status_created_idx").on(t.status, t.created_at),
    check("link_requests_parents_note_check", sql`${t.parents_note} is null or char_length(${t.parents_note}) <= 500`),
  ],
);

export const relativeSuggestions = pgTable(
  "relative_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    suggested_by: uuid("suggested_by")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    relation: text("relation").notNull(),
    note: text("note"),
    status: relativeSuggestionStatus("status").notNull().default("pending"),
    person_id: uuid("person_id").references(() => people.id, { onDelete: "set null" }),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    handled_by: uuid("handled_by").references(() => profiles.id, { onDelete: "set null" }),
    handled_at: timestamptz("handled_at"),
  },
  (t) => [
    index("relative_suggestions_status_created_idx").on(t.status, t.created_at),
    index("relative_suggestions_by_idx").on(t.suggested_by, t.created_at),
    check("relative_suggestions_name_check", sql`char_length(btrim(${t.name})) between 2 and 120`),
    check("relative_suggestions_relation_check", sql`char_length(btrim(${t.relation})) between 2 and 120`),
    check("relative_suggestions_note_check", sql`${t.note} is null or char_length(${t.note}) <= 500`),
  ],
);

export const claimSearchLog = pgTable(
  "claim_search_log",
  {
    profile_id: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull().default(sql`current_date`),
    n: integer("n").notNull().default(0),
    last_q: text("last_q"),
  },
  (t) => [primaryKey({ columns: [t.profile_id, t.day] })],
);

export const familySettings = pgTable("family_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
  updated_by: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
});

export const pinDevices = pgTable(
  "pin_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    profile_id: uuid("profile_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    token_hash: text("token_hash").notNull(),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    last_used_at: timestamptz("last_used_at").notNull().default(sql`now()`),
    user_agent_hint: text("user_agent_hint"),
  },
  (t) => [
    uniqueIndex("pin_devices_token_hash_uidx").on(t.token_hash),
    index("pin_devices_profile_last_used_idx").on(t.profile_id, t.last_used_at),
    check("pin_devices_token_hash_format", sql`${t.token_hash} ~ '^[0-9a-f]{64}$'`),
    check("pin_devices_hint_len", sql`${t.user_agent_hint} is null or char_length(${t.user_agent_hint}) <= 60`),
  ],
);

// ── profile timeline ────────────────────────────────────────────────────────

export const driveConnection = pgTable(
  "drive_connection",
  {
    id: smallint("id").primaryKey().default(1),
    refresh_token_enc: text("refresh_token_enc").notNull(),
    google_email: text("google_email"),
    root_folder_id: text("root_folder_id").notNull(),
    connected_by: uuid("connected_by").references(() => profiles.id, { onDelete: "set null" }),
    connected_at: timestamptz("connected_at").notNull().default(sql`now()`),
  },
  (t) => [check("drive_connection_id_check", sql`${t.id} = 1`)],
);

export const posts = pgTable(
  "posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    person_id: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    author_id: uuid("author_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" })
      .default(authUid),
    author_name: text("author_name").notNull(),
    title: text("title"),
    body: text("body"),
    date_value: date("date_value", { mode: "string" }),
    date_precision: datePrecisionType("date_precision").notNull().default("year"),
    location: text("location"),
    video_provider: text("video_provider"),
    video_ref: text("video_ref"),
    video_url: text("video_url"),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    updated_at: timestamptz("updated_at").notNull().default(sql`now()`),
    deleted_at: timestamptz("deleted_at"),
    deleted_by: uuid("deleted_by").references(() => profiles.id, { onDelete: "set null" }),
  },
  (t) => [
    index("posts_person_idx")
      .on(t.person_id)
      .where(sql`${t.deleted_at} is null`),
    check("posts_author_name_check", sql`char_length(${t.author_name}) between 1 and 120`),
    check("posts_title_check", sql`char_length(${t.title}) <= 200`),
    check("posts_body_check", sql`char_length(${t.body}) <= 10000`),
    check("posts_location_check", sql`char_length(${t.location}) <= 200`),
    check("posts_video_provider_check", sql`${t.video_provider} in ('youtube', 'facebook', 'instagram')`),
    check("posts_video_ref_check", sql`char_length(${t.video_ref}) <= 500`),
    check("posts_video_url_check", sql`char_length(${t.video_url}) <= 1000`),
    check("posts_check", sql`(${t.video_provider} is null) = (${t.video_ref} is null)`),
  ],
);

export const postMedia = pgTable(
  "post_media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    post_id: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    position: smallint("position").notNull(),
    drive_original_id: text("drive_original_id").notNull(),
    drive_display_id: text("drive_display_id").notNull(),
    mime: text("mime").notNull(),
    bytes_original: integer("bytes_original").notNull(),
    width: integer("width"),
    height: integer("height"),
    // No drive_trashed_at: supabase/migrations/20260604000034_bin_deleted_photos.sql
    // was never applied to the live database, so the column does not exist.
    // src/lib/drive/bin.ts reads and writes it with plain SQL and reports "not
    // available" while it is missing. Add it here (with its partial index
    // post_media_untrashed_idx) in the same change that adds it to the database.
  },
  (t) => [
    unique("post_media_post_id_position_key").on(t.post_id, t.position),
    index("post_media_post_idx").on(t.post_id),
    check("post_media_position_check", sql`${t.position} between 0 and 4`),
    check("post_media_mime_check", sql`${t.mime} in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')`),
    check("post_media_bytes_original_check", sql`${t.bytes_original} > 0 and ${t.bytes_original} <= 15728640`),
    check("post_media_width_check", sql`${t.width} > 0`),
    check("post_media_height_check", sql`${t.height} > 0`),
  ],
);

export const postTags = pgTable(
  "post_tags",
  {
    post_id: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    person_id: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.post_id, t.person_id] }), index("post_tags_person_idx").on(t.person_id)],
);

export const postHearts = pgTable(
  "post_hearts",
  {
    post_id: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    user_id: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" })
      .default(authUid),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.post_id, t.user_id] })],
);

export const postComments = pgTable(
  "post_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    post_id: uuid("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    author_id: uuid("author_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" })
      .default(authUid),
    author_name: text("author_name").notNull(),
    body: text("body").notNull(),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
    deleted_at: timestamptz("deleted_at"),
    deleted_by: uuid("deleted_by").references(() => profiles.id, { onDelete: "set null" }),
  },
  (t) => [
    index("post_comments_post_idx")
      .on(t.post_id)
      .where(sql`${t.deleted_at} is null`),
    check("post_comments_author_name_check", sql`char_length(${t.author_name}) between 1 and 120`),
    check("post_comments_body_check", sql`char_length(${t.body}) between 1 and 2000`),
  ],
);

export const mediaUploads = pgTable(
  "media_uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    user_id: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    variant: text("variant").notNull(),
    mime: text("mime").notNull(),
    expected_bytes: integer("expected_bytes").notNull(),
    session_url: text("session_url").notNull(),
    received_bytes: integer("received_bytes").notNull().default(0),
    drive_file_id: text("drive_file_id"),
    created_at: timestamptz("created_at").notNull().default(sql`now()`),
  },
  (t) => [
    index("media_uploads_user_idx").on(t.user_id, t.created_at),
    check("media_uploads_variant_check", sql`${t.variant} in ('original', 'display')`),
    check("media_uploads_mime_check", sql`${t.mime} in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')`),
    check("media_uploads_expected_bytes_check", sql`${t.expected_bytes} > 0 and ${t.expected_bytes} <= 15728640`),
  ],
);

// ── row types (the shapes supabase-js used to return) ───────────────────────

export type UserRole = (typeof userRole.enumValues)[number];
export type PersonRow = typeof people.$inferSelect;
export type ProfileRow = typeof profiles.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type RelationshipRow = typeof relationships.$inferSelect;
export type LinkRequestRow = typeof linkRequests.$inferSelect;
export type RelativeSuggestionRow = typeof relativeSuggestions.$inferSelect;
export type PinDeviceRow = typeof pinDevices.$inferSelect;
export type PostRow = typeof posts.$inferSelect;
export type PostMediaRow = typeof postMedia.$inferSelect;
export type PostCommentRow = typeof postComments.$inferSelect;
export type MediaUploadRow = typeof mediaUploads.$inferSelect;
export type AuditLogRow = typeof auditLog.$inferSelect;
export type SettingsRow = typeof settings.$inferSelect;
export type TranscriptRow = typeof transcripts.$inferSelect;
export type ExtractionProposalRow = typeof extractionProposals.$inferSelect;
export type ClaimSearchLogRow = typeof claimSearchLog.$inferSelect;
export type FamilySettingRow = typeof familySettings.$inferSelect;
export type DriveConnectionRow = typeof driveConnection.$inferSelect;
export type PostTagRow = typeof postTags.$inferSelect;
export type PostHeartRow = typeof postHearts.$inferSelect;
