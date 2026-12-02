import { relations } from "drizzle-orm/relations";
import { profiles, audit_log, drive_connection, events, people, transcripts, extraction_proposals, link_requests, media_uploads, user, post_comments, posts, post_media, relationships, relative_suggestions, family_settings, pin_devices, session, account, post_tags, post_hearts, claim_search_log } from "./schema";

export const audit_logRelations = relations(audit_log, ({one}) => ({
	profile: one(profiles, {
		fields: [audit_log.actor_id],
		references: [profiles.id]
	}),
}));

export const profilesRelations = relations(profiles, ({one, many}) => ({
	audit_logs: many(audit_log),
	drive_connections: many(drive_connection),
	events: many(events),
	extraction_proposals: many(extraction_proposals),
	link_requests_profile_id: many(link_requests, {
		relationName: "link_requests_profile_id_profiles_id"
	}),
	link_requests_reviewed_by: many(link_requests, {
		relationName: "link_requests_reviewed_by_profiles_id"
	}),
	media_uploads: many(media_uploads),
	post_comments_author_id: many(post_comments, {
		relationName: "post_comments_author_id_profiles_id"
	}),
	post_comments_deleted_by: many(post_comments, {
		relationName: "post_comments_deleted_by_profiles_id"
	}),
	posts_author_id: many(posts, {
		relationName: "posts_author_id_profiles_id"
	}),
	posts_deleted_by: many(posts, {
		relationName: "posts_deleted_by_profiles_id"
	}),
	profile_approved_by: one(profiles, {
		fields: [profiles.approved_by],
		references: [profiles.id],
		relationName: "profiles_approved_by_profiles_id"
	}),
	profiles_approved_by: many(profiles, {
		relationName: "profiles_approved_by_profiles_id"
	}),
	profile_invited_by: one(profiles, {
		fields: [profiles.invited_by],
		references: [profiles.id],
		relationName: "profiles_invited_by_profiles_id"
	}),
	profiles_invited_by: many(profiles, {
		relationName: "profiles_invited_by_profiles_id"
	}),
	person: one(people, {
		fields: [profiles.person_id],
		references: [people.id]
	}),
	user: one(user, {
		fields: [profiles.id],
		references: [user.id]
	}),
	relative_suggestions_handled_by: many(relative_suggestions, {
		relationName: "relative_suggestions_handled_by_profiles_id"
	}),
	relative_suggestions_suggested_by: many(relative_suggestions, {
		relationName: "relative_suggestions_suggested_by_profiles_id"
	}),
	transcripts: many(transcripts),
	family_settings: many(family_settings),
	pin_devices: many(pin_devices),
	post_hearts: many(post_hearts),
	claim_search_logs: many(claim_search_log),
}));

export const drive_connectionRelations = relations(drive_connection, ({one}) => ({
	profile: one(profiles, {
		fields: [drive_connection.connected_by],
		references: [profiles.id]
	}),
}));

export const eventsRelations = relations(events, ({one}) => ({
	profile: one(profiles, {
		fields: [events.contributed_by],
		references: [profiles.id]
	}),
	person: one(people, {
		fields: [events.person_id],
		references: [people.id]
	}),
	transcript: one(transcripts, {
		fields: [events.source_transcript_id],
		references: [transcripts.id]
	}),
}));

export const peopleRelations = relations(people, ({one, many}) => ({
	events: many(events),
	link_requests: many(link_requests),
	person_father_id: one(people, {
		fields: [people.father_id],
		references: [people.id],
		relationName: "people_father_id_people_id"
	}),
	people_father_id: many(people, {
		relationName: "people_father_id_people_id"
	}),
	person_mother_id: one(people, {
		fields: [people.mother_id],
		references: [people.id],
		relationName: "people_mother_id_people_id"
	}),
	people_mother_id: many(people, {
		relationName: "people_mother_id_people_id"
	}),
	user: one(user, {
		fields: [people.created_by],
		references: [user.id]
	}),
	posts: many(posts),
	profiles: many(profiles),
	relationships_person_a_id: many(relationships, {
		relationName: "relationships_person_a_id_people_id"
	}),
	relationships_person_b_id: many(relationships, {
		relationName: "relationships_person_b_id_people_id"
	}),
	relative_suggestions: many(relative_suggestions),
	transcripts: many(transcripts),
	post_tags: many(post_tags),
}));

export const transcriptsRelations = relations(transcripts, ({one, many}) => ({
	events: many(events),
	extraction_proposals: many(extraction_proposals),
	person: one(people, {
		fields: [transcripts.recorded_with],
		references: [people.id]
	}),
	profile: one(profiles, {
		fields: [transcripts.uploaded_by],
		references: [profiles.id]
	}),
}));

export const extraction_proposalsRelations = relations(extraction_proposals, ({one}) => ({
	profile: one(profiles, {
		fields: [extraction_proposals.reviewed_by],
		references: [profiles.id]
	}),
	transcript: one(transcripts, {
		fields: [extraction_proposals.transcript_id],
		references: [transcripts.id]
	}),
}));

export const link_requestsRelations = relations(link_requests, ({one}) => ({
	person: one(people, {
		fields: [link_requests.person_id],
		references: [people.id]
	}),
	profile_profile_id: one(profiles, {
		fields: [link_requests.profile_id],
		references: [profiles.id],
		relationName: "link_requests_profile_id_profiles_id"
	}),
	profile_reviewed_by: one(profiles, {
		fields: [link_requests.reviewed_by],
		references: [profiles.id],
		relationName: "link_requests_reviewed_by_profiles_id"
	}),
}));

export const media_uploadsRelations = relations(media_uploads, ({one}) => ({
	profile: one(profiles, {
		fields: [media_uploads.user_id],
		references: [profiles.id]
	}),
}));

export const userRelations = relations(user, ({many}) => ({
	people: many(people),
	profiles: many(profiles),
	sessions: many(session),
	accounts: many(account),
}));

export const post_commentsRelations = relations(post_comments, ({one}) => ({
	profile_author_id: one(profiles, {
		fields: [post_comments.author_id],
		references: [profiles.id],
		relationName: "post_comments_author_id_profiles_id"
	}),
	profile_deleted_by: one(profiles, {
		fields: [post_comments.deleted_by],
		references: [profiles.id],
		relationName: "post_comments_deleted_by_profiles_id"
	}),
	post: one(posts, {
		fields: [post_comments.post_id],
		references: [posts.id]
	}),
}));

export const postsRelations = relations(posts, ({one, many}) => ({
	post_comments: many(post_comments),
	post_medias: many(post_media),
	profile_author_id: one(profiles, {
		fields: [posts.author_id],
		references: [profiles.id],
		relationName: "posts_author_id_profiles_id"
	}),
	profile_deleted_by: one(profiles, {
		fields: [posts.deleted_by],
		references: [profiles.id],
		relationName: "posts_deleted_by_profiles_id"
	}),
	person: one(people, {
		fields: [posts.person_id],
		references: [people.id]
	}),
	post_tags: many(post_tags),
	post_hearts: many(post_hearts),
}));

export const post_mediaRelations = relations(post_media, ({one}) => ({
	post: one(posts, {
		fields: [post_media.post_id],
		references: [posts.id]
	}),
}));

export const relationshipsRelations = relations(relationships, ({one}) => ({
	person_person_a_id: one(people, {
		fields: [relationships.person_a_id],
		references: [people.id],
		relationName: "relationships_person_a_id_people_id"
	}),
	person_person_b_id: one(people, {
		fields: [relationships.person_b_id],
		references: [people.id],
		relationName: "relationships_person_b_id_people_id"
	}),
}));

export const relative_suggestionsRelations = relations(relative_suggestions, ({one}) => ({
	profile_handled_by: one(profiles, {
		fields: [relative_suggestions.handled_by],
		references: [profiles.id],
		relationName: "relative_suggestions_handled_by_profiles_id"
	}),
	person: one(people, {
		fields: [relative_suggestions.person_id],
		references: [people.id]
	}),
	profile_suggested_by: one(profiles, {
		fields: [relative_suggestions.suggested_by],
		references: [profiles.id],
		relationName: "relative_suggestions_suggested_by_profiles_id"
	}),
}));

export const family_settingsRelations = relations(family_settings, ({one}) => ({
	profile: one(profiles, {
		fields: [family_settings.updated_by],
		references: [profiles.id]
	}),
}));

export const pin_devicesRelations = relations(pin_devices, ({one}) => ({
	profile: one(profiles, {
		fields: [pin_devices.profile_id],
		references: [profiles.id]
	}),
}));

export const sessionRelations = relations(session, ({one}) => ({
	user: one(user, {
		fields: [session.user_id],
		references: [user.id]
	}),
}));

export const accountRelations = relations(account, ({one}) => ({
	user: one(user, {
		fields: [account.user_id],
		references: [user.id]
	}),
}));

export const post_tagsRelations = relations(post_tags, ({one}) => ({
	person: one(people, {
		fields: [post_tags.person_id],
		references: [people.id]
	}),
	post: one(posts, {
		fields: [post_tags.post_id],
		references: [posts.id]
	}),
}));

export const post_heartsRelations = relations(post_hearts, ({one}) => ({
	post: one(posts, {
		fields: [post_hearts.post_id],
		references: [posts.id]
	}),
	profile: one(profiles, {
		fields: [post_hearts.user_id],
		references: [profiles.id]
	}),
}));

export const claim_search_logRelations = relations(claim_search_log, ({one}) => ({
	profile: one(profiles, {
		fields: [claim_search_log.profile_id],
		references: [profiles.id]
	}),
}));