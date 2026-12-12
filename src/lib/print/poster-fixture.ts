/**
 * A made-up family for tests: about the size and shape of a real one (several
 * hundred people over six generations, married-in partners, a second marriage,
 * a marriage between cousins). Deterministic, so tests can rely on it.
 */

import type { PersonInput, RelationshipInput } from "@/lib/graph/transform";

const NAMES = ["Adam", "Basil", "Celine", "Dina", "Elias", "Farah", "George", "Hana", "Isaac", "Jana", "Karim", "Lina", "Maya", "Nabil", "Omar", "Rana", "Sami", "Tala", "Yara", "Zaid"];

export function fixtureFamily(target = 300): { people: PersonInput[]; relationships: RelationshipInput[] } {
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const people: PersonInput[] = [];
  const relationships: RelationshipInput[] = [];
  let n = 0;
  const person = (gender: "m" | "f", father: string | null, mother: string | null, family: string, born: number): PersonInput => {
    const id = `p${String(++n).padStart(4, "0")}`;
    const p: PersonInput = {
      id,
      slug: id,
      given_en: `${NAMES[n % NAMES.length]} ${n}`,
      given_ar: null,
      family_name_en: family,
      family_name_ar: null,
      father_id: father,
      mother_id: mother,
      gender,
      is_placeholder: false,
      photo_url: null,
      pos_x: null,
      pos_y: null,
      birth_date: `${born}-01-01`,
      death_date: null,
    };
    people.push(p);
    return p;
  };
  const marry = (a: PersonInput, b: PersonInput, status: RelationshipInput["status"] = "current", order = 1) => {
    relationships.push({ id: `r${relationships.length + 1}`, person_a_id: a.id, person_b_id: b.id, type: "spouse", status, order_index: order });
  };

  // Generation by generation, each couple has a few children until the family is big enough.
  const root = person("m", null, null, "Haddad", 1900);
  const rootWife = person("f", null, null, "Saleh", 1903);
  marry(root, rootWife);
  let couples: [PersonInput, PersonInput][] = [[root, rootWife]];
  const perGeneration = [6, 4, 3, 3, 2];
  for (let g = 0; g < perGeneration.length && people.length < target; g++) {
    const next: [PersonInput, PersonInput][] = [];
    for (const [father, mother] of couples) {
      const kids = Math.max(1, Math.round(perGeneration[g] * (0.5 + rand())));
      for (let k = 0; k < kids && people.length < target; k++) {
        const gender = rand() < 0.5 ? "m" : "f";
        const born = 1925 + g * 25 + k * 2;
        const child = person(gender, father.id, mother.id, "Haddad", born);
        if (g < perGeneration.length - 1 && rand() < 0.75 && people.length < target) {
          const spouse = person(gender === "m" ? "f" : "m", null, null, ["Khoury", "Nasser", "Aziz"][k % 3], born + 1);
          marry(child, spouse);
          next.push(gender === "m" ? [child, spouse] : [spouse, child]);
        }
      }
    }
    couples = next;
  }
  // A second marriage, and two cousins who married each other.
  const married = people.filter((p) => p.father_id && relationships.some((r) => r.person_a_id === p.id));
  const widower = married[1];
  if (widower) {
    const first = relationships.find((r) => r.person_a_id === widower.id)!;
    first.status = "widowed";
    marry(widower, person(widower.gender === "m" ? "f" : "m", null, null, "Aziz", 1950), "current", 2);
  }
  const single = people.filter((p) => p.father_id && !relationships.some((r) => r.person_a_id === p.id || r.person_b_id === p.id));
  const a = single.find((p) => p.gender === "m");
  const b = a && single.find((p) => p.gender === "f" && p.father_id !== a.father_id);
  if (a && b) marry(a, b);
  return { people, relationships };
}
