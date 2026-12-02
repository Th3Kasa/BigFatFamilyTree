import { pgTable, foreignKey, pgPolicy, check, uuid, text, jsonb, timestamp, smallint, date, uniqueIndex, index, integer, unique, boolean, doublePrecision, primaryKey, pgMaterializedView, pgEnum } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

export const date_precision_type = pgEnum("date_precision_type", ['exact', 'year', 'decade', 'before', 'after', 'around'])
export const event_source_type = pgEnum("event_source_type", ['grandma_transcript', 'family_contribution', 'document', 'admin'])
export const event_type = pgEnum("event_type", ['birth', 'death', 'marriage', 'divorce', 'engagement', 'migration', 'education', 'notable_story', 'custom'])
export const gender_type = pgEnum("gender_type", ['m', 'f', 'unknown'])
export const link_request_status = pgEnum("link_request_status", ['pending', 'approved', 'declined', 'cancelled'])
export const proposal_status_type = pgEnum("proposal_status_type", ['pending', 'approved', 'rejected'])
export const relationship_status_type = pgEnum("relationship_status_type", ['current', 'divorced', 'widowed'])
export const relationship_type = pgEnum("relationship_type", ['spouse', 'adopted_by', 'raised_by', 'godparent'])
export const relative_suggestion_status = pgEnum("relative_suggestion_status", ['pending', 'added', 'already_in_tree', 'dismissed'])
export const user_role = pgEnum("user_role", ['admin', 'editor', 'viewer'])


export const audit_log = pgTable("audit_log", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	actor_id: uuid(),
	table_name: text().notNull(),
	row_id: uuid(),
	operation: text().notNull(),
	before: jsonb(),
	after: jsonb(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.actor_id],
			foreignColumns: [profiles.id],
			name: "audit_log_actor_id_fkey"
		}).onDelete("set null"),
	pgPolicy("audit_log_admin_select", { as: "permissive", for: "select", to: ["public"], using: sql`(EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = 'admin'::user_role))))` }),
	check("audit_log_operation_check", sql`operation = ANY (ARRAY['insert'::text, 'update'::text, 'delete'::text])`),
]);

export const drive_connection = pgTable("drive_connection", {
	id: smallint().default(1).primaryKey().notNull(),
	refresh_token_enc: text().notNull(),
	google_email: text(),
	root_folder_id: text().notNull(),
	connected_by: uuid(),
	connected_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.connected_by],
			foreignColumns: [profiles.id],
			name: "drive_connection_connected_by_fkey"
		}).onDelete("set null"),
	check("drive_connection_id_check", sql`id = 1`),
]);

export const events = pgTable("events", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	person_id: uuid().notNull(),
	type: event_type().notNull(),
	custom_label: text(),
	date_value: date(),
	date_precision: date_precision_type().default('exact').notNull(),
	location: text(),
	story_ar: text(),
	story_en: text(),
	audio_url: text(),
	source_transcript_id: uuid(),
	source_type: event_source_type().default('admin').notNull(),
	contributed_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.contributed_by],
			foreignColumns: [profiles.id],
			name: "events_contributed_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "events_person_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.source_transcript_id],
			foreignColumns: [transcripts.id],
			name: "events_source_transcript_id_fkey"
		}),
	pgPolicy("events_select_approved", { as: "permissive", for: "select", to: ["public"], using: sql`( SELECT is_approved() AS is_approved)` }),
	pgPolicy("events_write_memory_editor", { as: "permissive", for: "all", to: ["public"] }),
	pgPolicy("events_write_scoped", { as: "permissive", for: "all", to: ["public"] }),
]);

export const extraction_proposals = pgTable("extraction_proposals", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	transcript_id: uuid().notNull(),
	proposed_changes: jsonb().default([]).notNull(),
	confidence_notes: jsonb().default([]).notNull(),
	status: proposal_status_type().default('pending').notNull(),
	reviewed_by: uuid(),
	reviewed_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.reviewed_by],
			foreignColumns: [profiles.id],
			name: "extraction_proposals_reviewed_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.transcript_id],
			foreignColumns: [transcripts.id],
			name: "extraction_proposals_transcript_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("proposals_select_approved", { as: "permissive", for: "select", to: ["public"], using: sql`( SELECT is_approved() AS is_approved)` }),
	pgPolicy("proposals_write_editor", { as: "permissive", for: "all", to: ["public"] }),
]);

export const link_requests = pgTable("link_requests", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	profile_id: uuid().notNull(),
	person_id: uuid(),
	parents_note: text(),
	status: link_request_status().default('pending').notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	reviewed_by: uuid(),
	reviewed_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	uniqueIndex("link_requests_one_pending_per_profile").using("btree", table.profile_id.asc().nullsLast().op("uuid_ops")).where(sql`(status = 'pending'::link_request_status)`),
	index("link_requests_status_created_idx").using("btree", table.status.asc().nullsLast().op("timestamptz_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "link_requests_person_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.profile_id],
			foreignColumns: [profiles.id],
			name: "link_requests_profile_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.reviewed_by],
			foreignColumns: [profiles.id],
			name: "link_requests_reviewed_by_fkey"
		}).onDelete("set null"),
	pgPolicy("link_requests_admin_all", { as: "permissive", for: "all", to: ["public"], using: sql`is_admin()`, withCheck: sql`is_admin()`  }),
	pgPolicy("link_requests_cancel_own", { as: "permissive", for: "update", to: ["public"] }),
	pgPolicy("link_requests_insert_own", { as: "permissive", for: "insert", to: ["public"] }),
	pgPolicy("link_requests_select_own", { as: "permissive", for: "select", to: ["public"] }),
	check("link_requests_parents_note_check", sql`(parents_note IS NULL) OR (char_length(parents_note) <= 500)`),
]);

export const media_uploads = pgTable("media_uploads", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	user_id: uuid().notNull(),
	variant: text().notNull(),
	mime: text().notNull(),
	expected_bytes: integer().notNull(),
	session_url: text().notNull(),
	received_bytes: integer().default(0).notNull(),
	drive_file_id: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("media_uploads_user_idx").using("btree", table.user_id.asc().nullsLast().op("timestamptz_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [profiles.id],
			name: "media_uploads_user_id_fkey"
		}).onDelete("cascade"),
	check("media_uploads_expected_bytes_check", sql`(expected_bytes > 0) AND (expected_bytes <= 15728640)`),
	check("media_uploads_mime_check", sql`mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text, 'image/gif'::text])`),
	check("media_uploads_variant_check", sql`variant = ANY (ARRAY['original'::text, 'display'::text])`),
]);

export const people = pgTable("people", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	given_ar: text(),
	given_en: text(),
	father_name_ar: text(),
	father_name_en: text(),
	grandfather_name_ar: text(),
	grandfather_name_en: text(),
	great_grandfather_name_ar: text(),
	great_grandfather_name_en: text(),
	family_name_ar: text(),
	family_name_en: text(),
	gender: gender_type().default('unknown').notNull(),
	father_id: uuid(),
	mother_id: uuid(),
	is_placeholder: boolean().default(false).notNull(),
	photo_url: text(),
	notes_ar: text(),
	notes_en: text(),
	deleted_at: timestamp({ withTimezone: true, mode: 'string' }),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	pos_x: doublePrecision(),
	pos_y: doublePrecision(),
	birth_date: text(),
	death_date: text(),
	slug: text(),
	birth_order: integer(),
	created_by: uuid().default(sql`auth.uid()`),
}, (table) => [
	index("people_created_by_idx").using("btree", table.created_by.asc().nullsLast().op("uuid_ops")).where(sql`(created_by IS NOT NULL)`),
	foreignKey({
			columns: [table.father_id],
			foreignColumns: [table.id],
			name: "people_father_id_fkey"
		}),
	foreignKey({
			columns: [table.mother_id],
			foreignColumns: [table.id],
			name: "people_mother_id_fkey"
		}),
	foreignKey({
			columns: [table.created_by],
			foreignColumns: [user.id],
			name: "people_created_by_fkey"
		}).onDelete("set null"),
	unique("people_slug_key").on(table.slug),
	pgPolicy("people_delete_admin", { as: "permissive", for: "delete", to: ["public"], using: sql`is_admin()` }),
	pgPolicy("people_insert_editor", { as: "permissive", for: "insert", to: ["public"] }),
	pgPolicy("people_select_approved", { as: "permissive", for: "select", to: ["public"] }),
	pgPolicy("people_update_scoped", { as: "permissive", for: "update", to: ["public"] }),
	check("people_birth_order_range", sql`(birth_order IS NULL) OR ((birth_order >= 1) AND (birth_order <= 1000))`),
]);

export const post_comments = pgTable("post_comments", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	post_id: uuid().notNull(),
	author_id: uuid().default(sql`auth.uid()`).notNull(),
	author_name: text().notNull(),
	body: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	deleted_at: timestamp({ withTimezone: true, mode: 'string' }),
	deleted_by: uuid(),
}, (table) => [
	index("post_comments_post_idx").using("btree", table.post_id.asc().nullsLast().op("uuid_ops")).where(sql`(deleted_at IS NULL)`),
	foreignKey({
			columns: [table.author_id],
			foreignColumns: [profiles.id],
			name: "post_comments_author_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.deleted_by],
			foreignColumns: [profiles.id],
			name: "post_comments_deleted_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [posts.id],
			name: "post_comments_post_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("post_comments_insert", { as: "permissive", for: "insert", to: ["public"], withCheck: sql`((author_id = auth.uid()) AND (deleted_at IS NULL) AND (deleted_by IS NULL) AND (EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_comments.post_id))))`  }),
	pgPolicy("post_comments_read", { as: "permissive", for: "select", to: ["public"] }),
	check("post_comments_author_name_check", sql`(char_length(author_name) >= 1) AND (char_length(author_name) <= 120)`),
	check("post_comments_body_check", sql`(char_length(body) >= 1) AND (char_length(body) <= 2000)`),
]);

export const post_media = pgTable("post_media", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	post_id: uuid().notNull(),
	position: smallint().notNull(),
	drive_original_id: text().notNull(),
	drive_display_id: text().notNull(),
	mime: text().notNull(),
	bytes_original: integer().notNull(),
	width: integer(),
	height: integer(),
}, (table) => [
	index("post_media_post_idx").using("btree", table.post_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [posts.id],
			name: "post_media_post_id_fkey"
		}).onDelete("cascade"),
	unique("post_media_post_id_position_key").on(table.post_id, table.position),
	pgPolicy("post_media_read", { as: "permissive", for: "select", to: ["public"], using: sql`(EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_media.post_id)))` }),
	check("post_media_bytes_original_check", sql`(bytes_original > 0) AND (bytes_original <= 15728640)`),
	check("post_media_height_check", sql`height > 0`),
	check("post_media_mime_check", sql`mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text, 'image/gif'::text])`),
	check("post_media_position_check", sql`("position" >= 0) AND ("position" <= 4)`),
	check("post_media_width_check", sql`width > 0`),
]);

export const posts = pgTable("posts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	person_id: uuid().notNull(),
	author_id: uuid().default(sql`auth.uid()`).notNull(),
	author_name: text().notNull(),
	title: text(),
	body: text(),
	date_value: date(),
	date_precision: date_precision_type().default('year').notNull(),
	location: text(),
	video_provider: text(),
	video_ref: text(),
	video_url: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	deleted_at: timestamp({ withTimezone: true, mode: 'string' }),
	deleted_by: uuid(),
}, (table) => [
	index("posts_person_idx").using("btree", table.person_id.asc().nullsLast().op("uuid_ops")).where(sql`(deleted_at IS NULL)`),
	foreignKey({
			columns: [table.author_id],
			foreignColumns: [profiles.id],
			name: "posts_author_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.deleted_by],
			foreignColumns: [profiles.id],
			name: "posts_deleted_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "posts_person_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("posts_insert", { as: "permissive", for: "insert", to: ["public"], withCheck: sql`(( SELECT is_approved() AS is_approved) AND (author_id = auth.uid()) AND (deleted_at IS NULL) AND (deleted_by IS NULL))`  }),
	pgPolicy("posts_read", { as: "permissive", for: "select", to: ["public"] }),
	pgPolicy("posts_update_author", { as: "permissive", for: "update", to: ["public"] }),
	check("posts_author_name_check", sql`(char_length(author_name) >= 1) AND (char_length(author_name) <= 120)`),
	check("posts_body_check", sql`char_length(body) <= 10000`),
	check("posts_check", sql`(video_provider IS NULL) = (video_ref IS NULL)`),
	check("posts_location_check", sql`char_length(location) <= 200`),
	check("posts_title_check", sql`char_length(title) <= 200`),
	check("posts_video_provider_check", sql`video_provider = ANY (ARRAY['youtube'::text, 'facebook'::text, 'instagram'::text])`),
	check("posts_video_ref_check", sql`char_length(video_ref) <= 500`),
	check("posts_video_url_check", sql`char_length(video_url) <= 1000`),
]);

export const profiles = pgTable("profiles", {
	id: uuid().primaryKey().notNull(),
	display_name: text(),
	role: user_role().default('editor').notNull(),
	invited_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	canvas_viewport: jsonb(),
	full_name: text(),
	date_of_birth: date(),
	email: text(),
	person_id: uuid(),
	approved_at: timestamp({ withTimezone: true, mode: 'string' }),
	approved_by: uuid(),
	onboarded_at: timestamp({ withTimezone: true, mode: 'string' }),
	checklist_dismissed_at: timestamp({ withTimezone: true, mode: 'string' }),
	is_super_admin: boolean().default(false).notNull(),
	first_name: text(),
	last_name: text(),
	login_method: text().default('email').notNull(),
	name_key: text(),
	pin_must_change: boolean().default(false).notNull(),
	is_super_editor: boolean().default(false).notNull(),
}, (table) => [
	uniqueIndex("profiles_pin_identity_nobirthday_uidx").using("btree", table.name_key.asc().nullsLast().op("text_ops")).where(sql`((login_method = 'pin'::text) AND (date_of_birth IS NULL))`),
	uniqueIndex("profiles_pin_identity_uidx").using("btree", table.name_key.asc().nullsLast().op("date_ops"), table.date_of_birth.asc().nullsLast().op("date_ops")).where(sql`(login_method = 'pin'::text)`),
	foreignKey({
			columns: [table.approved_by],
			foreignColumns: [table.id],
			name: "profiles_approved_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.invited_by],
			foreignColumns: [table.id],
			name: "profiles_invited_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "profiles_person_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.id],
			foreignColumns: [user.id],
			name: "profiles_id_fkey"
		}).onDelete("cascade"),
	unique("profiles_person_id_key").on(table.person_id),
	pgPolicy("profiles_admin_write", { as: "permissive", for: "all", to: ["public"], using: sql`is_admin()`, withCheck: sql`is_admin()`  }),
	pgPolicy("profiles_select_admin", { as: "permissive", for: "select", to: ["public"] }),
	pgPolicy("profiles_select_self", { as: "permissive", for: "select", to: ["public"] }),
	check("profiles_date_of_birth_min", sql`(date_of_birth IS NULL) OR (date_of_birth >= '1900-01-01'::date)`),
	check("profiles_login_method_check", sql`login_method = ANY (ARRAY['email'::text, 'pin'::text])`),
	check("profiles_pin_identity_check", sql`(login_method <> 'pin'::text) OR (name_key IS NOT NULL)`),
	check("profiles_super_admin_is_admin", sql`(NOT is_super_admin) OR (role = 'admin'::user_role)`),
]);

export const relationships = pgTable("relationships", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	type: relationship_type().notNull(),
	person_a_id: uuid().notNull(),
	person_b_id: uuid().notNull(),
	start_date: date(),
	end_date: date(),
	status: relationship_status_type().default('current').notNull(),
	order_index: integer().default(1).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.person_a_id],
			foreignColumns: [people.id],
			name: "relationships_person_a_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.person_b_id],
			foreignColumns: [people.id],
			name: "relationships_person_b_id_fkey"
		}).onDelete("cascade"),
	pgPolicy("relationships_select_approved", { as: "permissive", for: "select", to: ["public"], using: sql`( SELECT is_approved() AS is_approved)` }),
	pgPolicy("relationships_write_scoped", { as: "permissive", for: "all", to: ["public"] }),
	check("relationships_different_people", sql`person_a_id <> person_b_id`),
]);

export const relative_suggestions = pgTable("relative_suggestions", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	suggested_by: uuid().notNull(),
	name: text().notNull(),
	relation: text().notNull(),
	note: text(),
	status: relative_suggestion_status().default('pending').notNull(),
	person_id: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	handled_by: uuid(),
	handled_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	index("relative_suggestions_by_idx").using("btree", table.suggested_by.asc().nullsLast().op("timestamptz_ops"), table.created_at.asc().nullsLast().op("uuid_ops")),
	index("relative_suggestions_status_created_idx").using("btree", table.status.asc().nullsLast().op("enum_ops"), table.created_at.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
			columns: [table.handled_by],
			foreignColumns: [profiles.id],
			name: "relative_suggestions_handled_by_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "relative_suggestions_person_id_fkey"
		}).onDelete("set null"),
	foreignKey({
			columns: [table.suggested_by],
			foreignColumns: [profiles.id],
			name: "relative_suggestions_suggested_by_fkey"
		}).onDelete("cascade"),
	pgPolicy("relative_suggestions_admin_all", { as: "permissive", for: "all", to: ["public"], using: sql`is_admin()`, withCheck: sql`is_admin()`  }),
	pgPolicy("relative_suggestions_insert_own", { as: "permissive", for: "insert", to: ["public"] }),
	pgPolicy("relative_suggestions_select_own", { as: "permissive", for: "select", to: ["public"] }),
	check("relative_suggestions_name_check", sql`(char_length(btrim(name)) >= 2) AND (char_length(btrim(name)) <= 120)`),
	check("relative_suggestions_note_check", sql`(note IS NULL) OR (char_length(note) <= 500)`),
	check("relative_suggestions_relation_check", sql`(char_length(btrim(relation)) >= 2) AND (char_length(btrim(relation)) <= 120)`),
]);

export const settings = pgTable("settings", {
	id: integer().primaryKey().notNull(),
	focal_person_id: uuid(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	pgPolicy("settings_select_authenticated", { as: "permissive", for: "select", to: ["public"], using: sql`(auth.role() = 'authenticated'::text)` }),
	pgPolicy("settings_update_admin", { as: "permissive", for: "update", to: ["public"] }),
	check("settings_id_check", sql`id = 1`),
]);

export const transcripts = pgTable("transcripts", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	audio_url: text().notNull(),
	raw_text_ar: text(),
	segments: jsonb(),
	recorded_at: date(),
	recorded_with: uuid(),
	uploaded_by: uuid(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.recorded_with],
			foreignColumns: [people.id],
			name: "transcripts_recorded_with_fkey"
		}),
	foreignKey({
			columns: [table.uploaded_by],
			foreignColumns: [profiles.id],
			name: "transcripts_uploaded_by_fkey"
		}).onDelete("set null"),
	pgPolicy("transcripts_select_approved", { as: "permissive", for: "select", to: ["public"], using: sql`( SELECT is_approved() AS is_approved)` }),
	pgPolicy("transcripts_write_editor", { as: "permissive", for: "all", to: ["public"] }),
]);

export const family_settings = pgTable("family_settings", {
	key: text().primaryKey().notNull(),
	value: text().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_by: uuid(),
}, (table) => [
	foreignKey({
			columns: [table.updated_by],
			foreignColumns: [profiles.id],
			name: "family_settings_updated_by_fkey"
		}).onDelete("set null"),
	pgPolicy("family_settings_insert_super", { as: "permissive", for: "insert", to: ["public"], withCheck: sql`( SELECT is_super_admin() AS is_super_admin)`  }),
	pgPolicy("family_settings_select_admin", { as: "permissive", for: "select", to: ["public"] }),
	pgPolicy("family_settings_update_super", { as: "permissive", for: "update", to: ["public"] }),
]);

export const pin_devices = pgTable("pin_devices", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	profile_id: uuid().notNull(),
	token_hash: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	last_used_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	user_agent_hint: text(),
}, (table) => [
	index("pin_devices_profile_last_used_idx").using("btree", table.profile_id.asc().nullsLast().op("timestamptz_ops"), table.last_used_at.asc().nullsLast().op("timestamptz_ops")),
	uniqueIndex("pin_devices_token_hash_uidx").using("btree", table.token_hash.asc().nullsLast().op("text_ops")),
	foreignKey({
			columns: [table.profile_id],
			foreignColumns: [profiles.id],
			name: "pin_devices_profile_id_fkey"
		}).onDelete("cascade"),
	check("pin_devices_hint_len", sql`(user_agent_hint IS NULL) OR (char_length(user_agent_hint) <= 60)`),
	check("pin_devices_token_hash_format", sql`token_hash ~ '^[0-9a-f]{64}$'::text`),
]);

export const user = pgTable("user", {
	id: uuid().primaryKey().notNull(),
	name: text().notNull(),
	email: text().notNull(),
	email_verified: boolean().default(false).notNull(),
	image: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	last_sign_in_at: timestamp({ withTimezone: true, mode: 'string' }),
}, (table) => [
	unique("user_email_key").on(table.email),
]);

export const session = pgTable("session", {
	id: uuid().primaryKey().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	token: text().notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	ip_address: text(),
	user_agent: text(),
	user_id: uuid().notNull(),
	auth_method: text(),
}, (table) => [
	index("session_user_id_idx").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "session_user_id_fkey"
		}).onDelete("cascade"),
	unique("session_token_key").on(table.token),
]);

export const account = pgTable("account", {
	id: uuid().primaryKey().notNull(),
	account_id: text().notNull(),
	provider_id: text().notNull(),
	user_id: uuid().notNull(),
	access_token: text(),
	refresh_token: text(),
	id_token: text(),
	access_token_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	refresh_token_expires_at: timestamp({ withTimezone: true, mode: 'string' }),
	scope: text(),
	password: text(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	uniqueIndex("account_provider_account_uidx").using("btree", table.provider_id.asc().nullsLast().op("text_ops"), table.account_id.asc().nullsLast().op("text_ops")),
	index("account_user_id_idx").using("btree", table.user_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [user.id],
			name: "account_user_id_fkey"
		}).onDelete("cascade"),
]);

export const verification = pgTable("verification", {
	id: uuid().primaryKey().notNull(),
	identifier: text().notNull(),
	value: text().notNull(),
	expires_at: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updated_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("verification_identifier_idx").using("btree", table.identifier.asc().nullsLast().op("text_ops")),
]);

export const post_tags = pgTable("post_tags", {
	post_id: uuid().notNull(),
	person_id: uuid().notNull(),
}, (table) => [
	index("post_tags_person_idx").using("btree", table.person_id.asc().nullsLast().op("uuid_ops")),
	foreignKey({
			columns: [table.person_id],
			foreignColumns: [people.id],
			name: "post_tags_person_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [posts.id],
			name: "post_tags_post_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.post_id, table.person_id], name: "post_tags_pkey"}),
	pgPolicy("post_tags_delete", { as: "permissive", for: "delete", to: ["public"], using: sql`(( SELECT is_approved() AS is_approved) AND (owns_person(person_id) OR ( SELECT is_admin() AS is_admin) OR (EXISTS ( SELECT 1
   FROM posts p
  WHERE ((p.id = post_tags.post_id) AND (p.author_id = auth.uid()))))))` }),
	pgPolicy("post_tags_insert", { as: "permissive", for: "insert", to: ["public"] }),
	pgPolicy("post_tags_read", { as: "permissive", for: "select", to: ["public"] }),
]);

export const post_hearts = pgTable("post_hearts", {
	post_id: uuid().notNull(),
	user_id: uuid().default(sql`auth.uid()`).notNull(),
	created_at: timestamp({ withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	foreignKey({
			columns: [table.post_id],
			foreignColumns: [posts.id],
			name: "post_hearts_post_id_fkey"
		}).onDelete("cascade"),
	foreignKey({
			columns: [table.user_id],
			foreignColumns: [profiles.id],
			name: "post_hearts_user_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.post_id, table.user_id], name: "post_hearts_pkey"}),
	pgPolicy("post_hearts_insert", { as: "permissive", for: "insert", to: ["public"], withCheck: sql`((user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_hearts.post_id))))`  }),
	pgPolicy("post_hearts_delete", { as: "permissive", for: "delete", to: ["public"] }),
	pgPolicy("post_hearts_read", { as: "permissive", for: "select", to: ["public"] }),
]);

export const claim_search_log = pgTable("claim_search_log", {
	profile_id: uuid().notNull(),
	day: date().default(sql`CURRENT_DATE`).notNull(),
	n: integer().default(0).notNull(),
	last_q: text(),
}, (table) => [
	foreignKey({
			columns: [table.profile_id],
			foreignColumns: [profiles.id],
			name: "claim_search_log_profile_id_fkey"
		}).onDelete("cascade"),
	primaryKey({ columns: [table.profile_id, table.day], name: "claim_search_log_pkey"}),
]);
export const person_groups = pgMaterializedView("person_groups", {	id: uuid(),
	major_group_ar: text(),
	major_group_en: text(),
	minor_group_ar: text(),
	minor_group_en: text(),
}).as(sql`WITH RECURSIVE patriline AS ( SELECT people.id, people.family_name_ar AS major_group_ar, people.family_name_en AS major_group_en, people.father_id, 0 AS depth FROM people WHERE (people.father_id IS NULL OR NOT (people.father_id IN ( SELECT people_1.id FROM people people_1 WHERE people_1.deleted_at IS NULL))) AND people.deleted_at IS NULL UNION ALL SELECT p_1.id, pl_1.major_group_ar, pl_1.major_group_en, p_1.father_id, pl_1.depth + 1 FROM people p_1 JOIN patriline pl_1 ON p_1.father_id = pl_1.id WHERE p_1.deleted_at IS NULL AND pl_1.depth < 30 ) SELECT p.id, COALESCE(pl.major_group_ar, p.family_name_ar) AS major_group_ar, COALESCE(pl.major_group_en, p.family_name_en) AS major_group_en, CASE WHEN fp.id IS NOT NULL AND p.family_name_ar IS NOT NULL AND p.family_name_ar <> COALESCE(fp.family_name_ar, ''::text) THEN p.family_name_ar ELSE NULL::text END AS minor_group_ar, CASE WHEN fp.id IS NOT NULL AND p.family_name_en IS NOT NULL AND p.family_name_en <> COALESCE(fp.family_name_en, ''::text) THEN p.family_name_en ELSE NULL::text END AS minor_group_en FROM people p LEFT JOIN patriline pl ON p.id = pl.id LEFT JOIN people fp ON p.father_id = fp.id WHERE p.deleted_at IS NULL`);