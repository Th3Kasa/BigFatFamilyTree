import { describe, it, expectTypeOf } from "vitest";
import type { events, people, relationships } from "@/lib/db/schema";

// The row types now come from the Drizzle schema (src/lib/db/schema.ts), which
// replaced the generated Supabase `Database` type: the enums must stay exact.
describe("Database types", () => {
  it("types the people, events and relationships rows from the schema", () => {
    type PeopleRow = typeof people.$inferSelect;
    type EventsRow = typeof events.$inferSelect;
    type RelationshipsRow = typeof relationships.$inferSelect;

    expectTypeOf<PeopleRow["id"]>().toBeString();
    expectTypeOf<PeopleRow["gender"]>().toEqualTypeOf<"m" | "f" | "unknown">();
    expectTypeOf<EventsRow["type"]>().toEqualTypeOf<
      | "birth"
      | "death"
      | "marriage"
      | "divorce"
      | "engagement"
      | "migration"
      | "education"
      | "notable_story"
      | "custom"
    >();
    expectTypeOf<RelationshipsRow["type"]>().toEqualTypeOf<
      "spouse" | "adopted_by" | "raised_by" | "godparent"
    >();
  });
});
