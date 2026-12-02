-- Current sql file was generated after introspecting the database
-- If you want to run this migration please uncomment this code before executing migrations
/*
CREATE TYPE "public"."date_precision_type" AS ENUM('exact', 'year', 'decade', 'before', 'after', 'around');--> statement-breakpoint
CREATE TYPE "public"."event_source_type" AS ENUM('grandma_transcript', 'family_contribution', 'document', 'admin');--> statement-breakpoint
CREATE TYPE "public"."event_type" AS ENUM('birth', 'death', 'marriage', 'divorce', 'engagement', 'migration', 'education', 'notable_story', 'custom');--> statement-breakpoint
CREATE TYPE "public"."gender_type" AS ENUM('m', 'f', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."link_request_status" AS ENUM('pending', 'approved', 'declined', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."proposal_status_type" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."relationship_status_type" AS ENUM('current', 'divorced', 'widowed');--> statement-breakpoint
CREATE TYPE "public"."relationship_type" AS ENUM('spouse', 'adopted_by', 'raised_by', 'godparent');--> statement-breakpoint
CREATE TYPE "public"."relative_suggestion_status" AS ENUM('pending', 'added', 'already_in_tree', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'editor', 'viewer');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_id" uuid,
	"table_name" text NOT NULL,
	"row_id" uuid,
	"operation" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_log_operation_check" CHECK (operation = ANY (ARRAY['insert'::text, 'update'::text, 'delete'::text]))
);
--> statement-breakpoint
ALTER TABLE "audit_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "drive_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"google_email" text,
	"root_folder_id" text NOT NULL,
	"connected_by" uuid,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_connection_id_check" CHECK (id = 1)
);
--> statement-breakpoint
ALTER TABLE "drive_connection" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"type" "event_type" NOT NULL,
	"custom_label" text,
	"date_value" date,
	"date_precision" date_precision_type DEFAULT 'exact' NOT NULL,
	"location" text,
	"story_ar" text,
	"story_en" text,
	"audio_url" text,
	"source_transcript_id" uuid,
	"source_type" "event_source_type" DEFAULT 'admin' NOT NULL,
	"contributed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "extraction_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transcript_id" uuid NOT NULL,
	"proposed_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"confidence_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" "proposal_status_type" DEFAULT 'pending' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "extraction_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "link_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"person_id" uuid,
	"parents_note" text,
	"status" "link_request_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "link_requests_parents_note_check" CHECK ((parents_note IS NULL) OR (char_length(parents_note) <= 500))
);
--> statement-breakpoint
ALTER TABLE "link_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "media_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"variant" text NOT NULL,
	"mime" text NOT NULL,
	"expected_bytes" integer NOT NULL,
	"session_url" text NOT NULL,
	"received_bytes" integer DEFAULT 0 NOT NULL,
	"drive_file_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_uploads_expected_bytes_check" CHECK ((expected_bytes > 0) AND (expected_bytes <= 15728640)),
	CONSTRAINT "media_uploads_mime_check" CHECK (mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text, 'image/gif'::text])),
	CONSTRAINT "media_uploads_variant_check" CHECK (variant = ANY (ARRAY['original'::text, 'display'::text]))
);
--> statement-breakpoint
ALTER TABLE "media_uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"given_ar" text,
	"given_en" text,
	"father_name_ar" text,
	"father_name_en" text,
	"grandfather_name_ar" text,
	"grandfather_name_en" text,
	"great_grandfather_name_ar" text,
	"great_grandfather_name_en" text,
	"family_name_ar" text,
	"family_name_en" text,
	"gender" "gender_type" DEFAULT 'unknown' NOT NULL,
	"father_id" uuid,
	"mother_id" uuid,
	"is_placeholder" boolean DEFAULT false NOT NULL,
	"photo_url" text,
	"notes_ar" text,
	"notes_en" text,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pos_x" double precision,
	"pos_y" double precision,
	"birth_date" text,
	"death_date" text,
	"slug" text,
	"birth_order" integer,
	"created_by" uuid DEFAULT auth.uid(),
	CONSTRAINT "people_slug_key" UNIQUE("slug"),
	CONSTRAINT "people_birth_order_range" CHECK ((birth_order IS NULL) OR ((birth_order >= 1) AND (birth_order <= 1000)))
);
--> statement-breakpoint
ALTER TABLE "people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"author_id" uuid DEFAULT auth.uid() NOT NULL,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	CONSTRAINT "post_comments_author_name_check" CHECK ((char_length(author_name) >= 1) AND (char_length(author_name) <= 120)),
	CONSTRAINT "post_comments_body_check" CHECK ((char_length(body) >= 1) AND (char_length(body) <= 2000))
);
--> statement-breakpoint
ALTER TABLE "post_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"drive_original_id" text NOT NULL,
	"drive_display_id" text NOT NULL,
	"mime" text NOT NULL,
	"bytes_original" integer NOT NULL,
	"width" integer,
	"height" integer,
	CONSTRAINT "post_media_post_id_position_key" UNIQUE("post_id","position"),
	CONSTRAINT "post_media_bytes_original_check" CHECK ((bytes_original > 0) AND (bytes_original <= 15728640)),
	CONSTRAINT "post_media_height_check" CHECK (height > 0),
	CONSTRAINT "post_media_mime_check" CHECK (mime = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/webp'::text, 'image/gif'::text])),
	CONSTRAINT "post_media_position_check" CHECK (("position" >= 0) AND ("position" <= 4)),
	CONSTRAINT "post_media_width_check" CHECK (width > 0)
);
--> statement-breakpoint
ALTER TABLE "post_media" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"person_id" uuid NOT NULL,
	"author_id" uuid DEFAULT auth.uid() NOT NULL,
	"author_name" text NOT NULL,
	"title" text,
	"body" text,
	"date_value" date,
	"date_precision" date_precision_type DEFAULT 'year' NOT NULL,
	"location" text,
	"video_provider" text,
	"video_ref" text,
	"video_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	CONSTRAINT "posts_author_name_check" CHECK ((char_length(author_name) >= 1) AND (char_length(author_name) <= 120)),
	CONSTRAINT "posts_body_check" CHECK (char_length(body) <= 10000),
	CONSTRAINT "posts_check" CHECK ((video_provider IS NULL) = (video_ref IS NULL)),
	CONSTRAINT "posts_location_check" CHECK (char_length(location) <= 200),
	CONSTRAINT "posts_title_check" CHECK (char_length(title) <= 200),
	CONSTRAINT "posts_video_provider_check" CHECK (video_provider = ANY (ARRAY['youtube'::text, 'facebook'::text, 'instagram'::text])),
	CONSTRAINT "posts_video_ref_check" CHECK (char_length(video_ref) <= 500),
	CONSTRAINT "posts_video_url_check" CHECK (char_length(video_url) <= 1000)
);
--> statement-breakpoint
ALTER TABLE "posts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"display_name" text,
	"role" "user_role" DEFAULT 'editor' NOT NULL,
	"invited_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"canvas_viewport" jsonb,
	"full_name" text,
	"date_of_birth" date,
	"email" text,
	"person_id" uuid,
	"approved_at" timestamp with time zone,
	"approved_by" uuid,
	"onboarded_at" timestamp with time zone,
	"checklist_dismissed_at" timestamp with time zone,
	"is_super_admin" boolean DEFAULT false NOT NULL,
	"first_name" text,
	"last_name" text,
	"login_method" text DEFAULT 'email' NOT NULL,
	"name_key" text,
	"pin_must_change" boolean DEFAULT false NOT NULL,
	"is_super_editor" boolean DEFAULT false NOT NULL,
	CONSTRAINT "profiles_person_id_key" UNIQUE("person_id"),
	CONSTRAINT "profiles_date_of_birth_min" CHECK ((date_of_birth IS NULL) OR (date_of_birth >= '1900-01-01'::date)),
	CONSTRAINT "profiles_login_method_check" CHECK (login_method = ANY (ARRAY['email'::text, 'pin'::text])),
	CONSTRAINT "profiles_pin_identity_check" CHECK ((login_method <> 'pin'::text) OR (name_key IS NOT NULL)),
	CONSTRAINT "profiles_super_admin_is_admin" CHECK ((NOT is_super_admin) OR (role = 'admin'::user_role))
);
--> statement-breakpoint
ALTER TABLE "profiles" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "relationship_type" NOT NULL,
	"person_a_id" uuid NOT NULL,
	"person_b_id" uuid NOT NULL,
	"start_date" date,
	"end_date" date,
	"status" "relationship_status_type" DEFAULT 'current' NOT NULL,
	"order_index" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "relationships_different_people" CHECK (person_a_id <> person_b_id)
);
--> statement-breakpoint
ALTER TABLE "relationships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "relative_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"suggested_by" uuid NOT NULL,
	"name" text NOT NULL,
	"relation" text NOT NULL,
	"note" text,
	"status" "relative_suggestion_status" DEFAULT 'pending' NOT NULL,
	"person_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	CONSTRAINT "relative_suggestions_name_check" CHECK ((char_length(btrim(name)) >= 2) AND (char_length(btrim(name)) <= 120)),
	CONSTRAINT "relative_suggestions_note_check" CHECK ((note IS NULL) OR (char_length(note) <= 500)),
	CONSTRAINT "relative_suggestions_relation_check" CHECK ((char_length(btrim(relation)) >= 2) AND (char_length(btrim(relation)) <= 120))
);
--> statement-breakpoint
ALTER TABLE "relative_suggestions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"focal_person_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "settings_id_check" CHECK (id = 1)
);
--> statement-breakpoint
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "transcripts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"audio_url" text NOT NULL,
	"raw_text_ar" text,
	"segments" jsonb,
	"recorded_at" date,
	"recorded_with" uuid,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transcripts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "family_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid
);
--> statement-breakpoint
ALTER TABLE "family_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "pin_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_agent_hint" text,
	CONSTRAINT "pin_devices_hint_len" CHECK ((user_agent_hint IS NULL) OR (char_length(user_agent_hint) <= 60)),
	CONSTRAINT "pin_devices_token_hash_format" CHECK (token_hash ~ '^[0-9a-f]{64}$'::text)
);
--> statement-breakpoint
ALTER TABLE "pin_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "user" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_sign_in_at" timestamp with time zone,
	CONSTRAINT "user_email_key" UNIQUE("email")
);
--> statement-breakpoint
ALTER TABLE "user" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL,
	"auth_method" text,
	CONSTRAINT "session_token_key" UNIQUE("token")
);
--> statement-breakpoint
ALTER TABLE "session" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "account" (
	"id" uuid PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "verification" (
	"id" uuid PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "verification" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_tags" (
	"post_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	CONSTRAINT "post_tags_pkey" PRIMARY KEY("post_id","person_id")
);
--> statement-breakpoint
ALTER TABLE "post_tags" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "post_hearts" (
	"post_id" uuid NOT NULL,
	"user_id" uuid DEFAULT auth.uid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_hearts_pkey" PRIMARY KEY("post_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "post_hearts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "claim_search_log" (
	"profile_id" uuid NOT NULL,
	"day" date DEFAULT CURRENT_DATE NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"last_q" text,
	CONSTRAINT "claim_search_log_pkey" PRIMARY KEY("profile_id","day")
);
--> statement-breakpoint
ALTER TABLE "claim_search_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_connection" ADD CONSTRAINT "drive_connection_connected_by_fkey" FOREIGN KEY ("connected_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_contributed_by_fkey" FOREIGN KEY ("contributed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_source_transcript_id_fkey" FOREIGN KEY ("source_transcript_id") REFERENCES "public"."transcripts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_proposals" ADD CONSTRAINT "extraction_proposals_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extraction_proposals" ADD CONSTRAINT "extraction_proposals_transcript_id_fkey" FOREIGN KEY ("transcript_id") REFERENCES "public"."transcripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_requests" ADD CONSTRAINT "link_requests_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_requests" ADD CONSTRAINT "link_requests_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_requests" ADD CONSTRAINT "link_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_uploads" ADD CONSTRAINT "media_uploads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_father_id_fkey" FOREIGN KEY ("father_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_mother_id_fkey" FOREIGN KEY ("mother_id") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "people" ADD CONSTRAINT "people_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_deleted_by_fkey" FOREIGN KEY ("deleted_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_media" ADD CONSTRAINT "post_media_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_deleted_by_fkey" FOREIGN KEY ("deleted_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationships" ADD CONSTRAINT "relationships_person_a_id_fkey" FOREIGN KEY ("person_a_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relationships" ADD CONSTRAINT "relationships_person_b_id_fkey" FOREIGN KEY ("person_b_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relative_suggestions" ADD CONSTRAINT "relative_suggestions_handled_by_fkey" FOREIGN KEY ("handled_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relative_suggestions" ADD CONSTRAINT "relative_suggestions_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "relative_suggestions" ADD CONSTRAINT "relative_suggestions_suggested_by_fkey" FOREIGN KEY ("suggested_by") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_recorded_with_fkey" FOREIGN KEY ("recorded_with") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transcripts" ADD CONSTRAINT "transcripts_uploaded_by_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "family_settings" ADD CONSTRAINT "family_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_devices" ADD CONSTRAINT "pin_devices_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "public"."people"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_tags" ADD CONSTRAINT "post_tags_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_hearts" ADD CONSTRAINT "post_hearts_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_hearts" ADD CONSTRAINT "post_hearts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claim_search_log" ADD CONSTRAINT "claim_search_log_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "link_requests_one_pending_per_profile" ON "link_requests" USING btree ("profile_id" uuid_ops) WHERE (status = 'pending'::link_request_status);--> statement-breakpoint
CREATE INDEX "link_requests_status_created_idx" ON "link_requests" USING btree ("status" timestamptz_ops,"created_at" timestamptz_ops);--> statement-breakpoint
CREATE INDEX "media_uploads_user_idx" ON "media_uploads" USING btree ("user_id" timestamptz_ops,"created_at" timestamptz_ops);--> statement-breakpoint
CREATE INDEX "people_created_by_idx" ON "people" USING btree ("created_by" uuid_ops) WHERE (created_by IS NOT NULL);--> statement-breakpoint
CREATE INDEX "post_comments_post_idx" ON "post_comments" USING btree ("post_id" uuid_ops) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE INDEX "post_media_post_idx" ON "post_media" USING btree ("post_id" uuid_ops);--> statement-breakpoint
CREATE INDEX "posts_person_idx" ON "posts" USING btree ("person_id" uuid_ops) WHERE (deleted_at IS NULL);--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_pin_identity_nobirthday_uidx" ON "profiles" USING btree ("name_key" text_ops) WHERE ((login_method = 'pin'::text) AND (date_of_birth IS NULL));--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_pin_identity_uidx" ON "profiles" USING btree ("name_key" date_ops,"date_of_birth" date_ops) WHERE (login_method = 'pin'::text);--> statement-breakpoint
CREATE INDEX "relative_suggestions_by_idx" ON "relative_suggestions" USING btree ("suggested_by" timestamptz_ops,"created_at" uuid_ops);--> statement-breakpoint
CREATE INDEX "relative_suggestions_status_created_idx" ON "relative_suggestions" USING btree ("status" enum_ops,"created_at" timestamptz_ops);--> statement-breakpoint
CREATE INDEX "pin_devices_profile_last_used_idx" ON "pin_devices" USING btree ("profile_id" timestamptz_ops,"last_used_at" timestamptz_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "pin_devices_token_hash_uidx" ON "pin_devices" USING btree ("token_hash" text_ops);--> statement-breakpoint
CREATE INDEX "session_user_id_idx" ON "session" USING btree ("user_id" uuid_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "account_provider_account_uidx" ON "account" USING btree ("provider_id" text_ops,"account_id" text_ops);--> statement-breakpoint
CREATE INDEX "account_user_id_idx" ON "account" USING btree ("user_id" uuid_ops);--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier" text_ops);--> statement-breakpoint
CREATE INDEX "post_tags_person_idx" ON "post_tags" USING btree ("person_id" uuid_ops);--> statement-breakpoint
CREATE MATERIALIZED VIEW "public"."person_groups" AS (WITH RECURSIVE patriline AS ( SELECT people.id, people.family_name_ar AS major_group_ar, people.family_name_en AS major_group_en, people.father_id, 0 AS depth FROM people WHERE (people.father_id IS NULL OR NOT (people.father_id IN ( SELECT people_1.id FROM people people_1 WHERE people_1.deleted_at IS NULL))) AND people.deleted_at IS NULL UNION ALL SELECT p_1.id, pl_1.major_group_ar, pl_1.major_group_en, p_1.father_id, pl_1.depth + 1 FROM people p_1 JOIN patriline pl_1 ON p_1.father_id = pl_1.id WHERE p_1.deleted_at IS NULL AND pl_1.depth < 30 ) SELECT p.id, COALESCE(pl.major_group_ar, p.family_name_ar) AS major_group_ar, COALESCE(pl.major_group_en, p.family_name_en) AS major_group_en, CASE WHEN fp.id IS NOT NULL AND p.family_name_ar IS NOT NULL AND p.family_name_ar <> COALESCE(fp.family_name_ar, ''::text) THEN p.family_name_ar ELSE NULL::text END AS minor_group_ar, CASE WHEN fp.id IS NOT NULL AND p.family_name_en IS NOT NULL AND p.family_name_en <> COALESCE(fp.family_name_en, ''::text) THEN p.family_name_en ELSE NULL::text END AS minor_group_en FROM people p LEFT JOIN patriline pl ON p.id = pl.id LEFT JOIN people fp ON p.father_id = fp.id WHERE p.deleted_at IS NULL);--> statement-breakpoint
CREATE POLICY "audit_log_admin_select" ON "audit_log" AS PERMISSIVE FOR SELECT TO public USING ((EXISTS ( SELECT 1
   FROM profiles p
  WHERE ((p.id = auth.uid()) AND (p.role = 'admin'::user_role)))));--> statement-breakpoint
CREATE POLICY "events_select_approved" ON "events" AS PERMISSIVE FOR SELECT TO public USING (( SELECT is_approved() AS is_approved));--> statement-breakpoint
CREATE POLICY "events_write_memory_editor" ON "events" AS PERMISSIVE FOR ALL TO public;--> statement-breakpoint
CREATE POLICY "events_write_scoped" ON "events" AS PERMISSIVE FOR ALL TO public;--> statement-breakpoint
CREATE POLICY "proposals_select_approved" ON "extraction_proposals" AS PERMISSIVE FOR SELECT TO public USING (( SELECT is_approved() AS is_approved));--> statement-breakpoint
CREATE POLICY "proposals_write_editor" ON "extraction_proposals" AS PERMISSIVE FOR ALL TO public;--> statement-breakpoint
CREATE POLICY "link_requests_admin_all" ON "link_requests" AS PERMISSIVE FOR ALL TO public USING (is_admin()) WITH CHECK (is_admin());--> statement-breakpoint
CREATE POLICY "link_requests_cancel_own" ON "link_requests" AS PERMISSIVE FOR UPDATE TO public;--> statement-breakpoint
CREATE POLICY "link_requests_insert_own" ON "link_requests" AS PERMISSIVE FOR INSERT TO public;--> statement-breakpoint
CREATE POLICY "link_requests_select_own" ON "link_requests" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "people_delete_admin" ON "people" AS PERMISSIVE FOR DELETE TO public USING (is_admin());--> statement-breakpoint
CREATE POLICY "people_insert_editor" ON "people" AS PERMISSIVE FOR INSERT TO public;--> statement-breakpoint
CREATE POLICY "people_select_approved" ON "people" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "people_update_scoped" ON "people" AS PERMISSIVE FOR UPDATE TO public;--> statement-breakpoint
CREATE POLICY "post_comments_insert" ON "post_comments" AS PERMISSIVE FOR INSERT TO public WITH CHECK (((author_id = auth.uid()) AND (deleted_at IS NULL) AND (deleted_by IS NULL) AND (EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_comments.post_id)))));--> statement-breakpoint
CREATE POLICY "post_comments_read" ON "post_comments" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "post_media_read" ON "post_media" AS PERMISSIVE FOR SELECT TO public USING ((EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_media.post_id))));--> statement-breakpoint
CREATE POLICY "posts_insert" ON "posts" AS PERMISSIVE FOR INSERT TO public WITH CHECK ((( SELECT is_approved() AS is_approved) AND (author_id = auth.uid()) AND (deleted_at IS NULL) AND (deleted_by IS NULL)));--> statement-breakpoint
CREATE POLICY "posts_read" ON "posts" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "posts_update_author" ON "posts" AS PERMISSIVE FOR UPDATE TO public;--> statement-breakpoint
CREATE POLICY "profiles_admin_write" ON "profiles" AS PERMISSIVE FOR ALL TO public USING (is_admin()) WITH CHECK (is_admin());--> statement-breakpoint
CREATE POLICY "profiles_select_admin" ON "profiles" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "profiles_select_self" ON "profiles" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "relationships_select_approved" ON "relationships" AS PERMISSIVE FOR SELECT TO public USING (( SELECT is_approved() AS is_approved));--> statement-breakpoint
CREATE POLICY "relationships_write_scoped" ON "relationships" AS PERMISSIVE FOR ALL TO public;--> statement-breakpoint
CREATE POLICY "relative_suggestions_admin_all" ON "relative_suggestions" AS PERMISSIVE FOR ALL TO public USING (is_admin()) WITH CHECK (is_admin());--> statement-breakpoint
CREATE POLICY "relative_suggestions_insert_own" ON "relative_suggestions" AS PERMISSIVE FOR INSERT TO public;--> statement-breakpoint
CREATE POLICY "relative_suggestions_select_own" ON "relative_suggestions" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "settings_select_authenticated" ON "settings" AS PERMISSIVE FOR SELECT TO public USING ((auth.role() = 'authenticated'::text));--> statement-breakpoint
CREATE POLICY "settings_update_admin" ON "settings" AS PERMISSIVE FOR UPDATE TO public;--> statement-breakpoint
CREATE POLICY "transcripts_select_approved" ON "transcripts" AS PERMISSIVE FOR SELECT TO public USING (( SELECT is_approved() AS is_approved));--> statement-breakpoint
CREATE POLICY "transcripts_write_editor" ON "transcripts" AS PERMISSIVE FOR ALL TO public;--> statement-breakpoint
CREATE POLICY "family_settings_insert_super" ON "family_settings" AS PERMISSIVE FOR INSERT TO public WITH CHECK (( SELECT is_super_admin() AS is_super_admin));--> statement-breakpoint
CREATE POLICY "family_settings_select_admin" ON "family_settings" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "family_settings_update_super" ON "family_settings" AS PERMISSIVE FOR UPDATE TO public;--> statement-breakpoint
CREATE POLICY "post_tags_delete" ON "post_tags" AS PERMISSIVE FOR DELETE TO public USING ((( SELECT is_approved() AS is_approved) AND (owns_person(person_id) OR ( SELECT is_admin() AS is_admin) OR (EXISTS ( SELECT 1
   FROM posts p
  WHERE ((p.id = post_tags.post_id) AND (p.author_id = auth.uid())))))));--> statement-breakpoint
CREATE POLICY "post_tags_insert" ON "post_tags" AS PERMISSIVE FOR INSERT TO public;--> statement-breakpoint
CREATE POLICY "post_tags_read" ON "post_tags" AS PERMISSIVE FOR SELECT TO public;--> statement-breakpoint
CREATE POLICY "post_hearts_insert" ON "post_hearts" AS PERMISSIVE FOR INSERT TO public WITH CHECK (((user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM posts p
  WHERE (p.id = post_hearts.post_id)))));--> statement-breakpoint
CREATE POLICY "post_hearts_delete" ON "post_hearts" AS PERMISSIVE FOR DELETE TO public;--> statement-breakpoint
CREATE POLICY "post_hearts_read" ON "post_hearts" AS PERMISSIVE FOR SELECT TO public;
*/