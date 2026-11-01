// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

const { afterCallbacks, storage, events, supabase } = vi.hoisted(() => {
  const storage = { list: vi.fn(), remove: vi.fn() };
  const events = { insert: vi.fn(), select: vi.fn(), single: vi.fn(), overlaps: vi.fn() };
  const supabase = {
    auth: { getUser: vi.fn() },
    storage: { from: vi.fn(() => storage) },
    from: vi.fn(() => events),
  };
  return { afterCallbacks: [] as (() => unknown)[], storage, events, supabase };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => afterCallbacks.push(fn) }));

import { createEvent } from "@/lib/actions/events";

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function memoryForm() {
  const f = new FormData();
  f.set("type", "notable_story");
  f.set("story_en", "Grandma's garden");
  f.set("photo_paths", "[]");
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  afterCallbacks.length = 0;
  supabase.auth.getUser.mockResolvedValue({ data: { user: { id: ME } } });
  events.insert.mockReturnValue(events);
  events.select.mockReturnValue(events);
  events.single.mockResolvedValue({ data: { id: "event-1" }, error: null });
  storage.remove.mockResolvedValue({ error: null });
});

describe("saving a memory tidies the member's unused memory photos", () => {
  it("removes only their own photos that are over a day old and in no memory", async () => {
    storage.list.mockResolvedValue({
      data: [
        { name: "old-loose.jpg", created_at: ago(2 * DAY) },
        { name: "old-used.jpg", created_at: ago(3 * DAY) },
        { name: "fresh.jpg", created_at: ago(60 * 1000) },
      ],
      error: null,
    });
    events.overlaps.mockResolvedValue({ data: [{ photo_paths: [`memories/${ME}/old-used.jpg`] }], error: null });

    const res = await createEvent(PERSON, { success: false }, memoryForm());
    expect(res).toMatchObject({ success: true });
    await afterCallbacks[0]();

    expect(storage.list).toHaveBeenCalledWith(`memories/${ME}`, { limit: 100 });
    expect(events.overlaps).toHaveBeenCalledWith("photo_paths", [`memories/${ME}/old-loose.jpg`, `memories/${ME}/old-used.jpg`]);
    expect(storage.remove).toHaveBeenCalledWith([`memories/${ME}/old-loose.jpg`]);
  });

  it("removes nothing if it can't tell which photos are in use", async () => {
    storage.list.mockResolvedValue({ data: [{ name: "old.jpg", created_at: ago(2 * DAY) }], error: null });
    events.overlaps.mockResolvedValue({ data: null, error: { message: "boom" } });
    await createEvent(PERSON, { success: false }, memoryForm());
    await afterCallbacks[0]();
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
