// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const { afterCallbacks, storage, events, supabase } = vi.hoisted(() => {
  const storage = { remove: vi.fn() };
  const events = { insert: vi.fn(), select: vi.fn(), single: vi.fn() };
  const supabase = {
    auth: { getUser: vi.fn() },
    rpc: vi.fn(),
    storage: { from: vi.fn(() => storage) },
    from: vi.fn(() => events),
  };
  return { afterCallbacks: [] as (() => unknown)[], storage, events, supabase };
});

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => afterCallbacks.push(fn) }));

import { createEvent, tidyMemoryPhotos } from "@/lib/actions/events";

const ME = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";
const sql = readFileSync(path.resolve(__dirname, "../../supabase/migrations/20260607000037_memory_photos.sql"), "utf8");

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

describe("tidying a member's unused memory photos", () => {
  it("saving a memory removes the old loose photos the database lists", async () => {
    supabase.rpc.mockResolvedValue({ data: [`memories/${ME}/a.jpg`, `memories/${ME}/b.jpg`], error: null });
    expect(await createEvent(PERSON, { success: false }, memoryForm())).toMatchObject({ success: true });
    await afterCallbacks[0]();
    expect(supabase.rpc).toHaveBeenCalledWith("my_old_loose_memory_photos");
    expect(storage.remove).toHaveBeenCalledWith([`memories/${ME}/a.jpg`, `memories/${ME}/b.jpg`]);
  });

  it("removes nothing when there is nothing loose, or the list can't be read", async () => {
    supabase.rpc.mockResolvedValueOnce({ data: [], error: null });
    await tidyMemoryPhotos();
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await tidyMemoryPhotos();
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("does nothing for someone signed out", async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: null } });
    await tidyMemoryPhotos();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});

describe("the loose-photo SQL", () => {
  it("caps uploads on the member's own loose photos and lists only their own old ones", () => {
    expect(sql).toMatch(/and \(select public\.my_loose_memory_photos\(\)\) < 24/);
    const fn = sql.slice(sql.indexOf("function public.my_old_loose_memory_photos()"));
    expect(fn).toMatch(/security definer set search_path = public/);
    expect(fn).toMatch(/o\.name like 'memories\/' \|\| auth\.uid\(\)::text \|\| '\/%'/);
    expect(fn).toMatch(/o\.created_at < now\(\) - interval '24 hours'/);
    expect(fn).toMatch(/not exists \(select 1 from public\.events e where o\.name = any \(e\.photo_paths\)\)/);
    expect(sql).toMatch(/revoke all on function public\.my_old_loose_memory_photos\(\) from public, anon;/);
  });
});
