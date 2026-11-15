import { describe, expect, test } from "vitest";
import { canMoveCards } from "./card-moves";

describe("who can move cards on the tree", () => {
  test("an editor at a computer (wide screen, mouse or trackpad) can", () => {
    expect(canMoveCards({ canEdit: true, desktop: true, finePointer: true })).toBe(true);
  });

  test("an editor on a phone can't: a drag moves the map instead", () => {
    expect(canMoveCards({ canEdit: true, desktop: false, finePointer: false })).toBe(false);
  });

  test("an editor on a tablet (wide, but a finger) can't", () => {
    expect(canMoveCards({ canEdit: true, desktop: true, finePointer: false })).toBe(false);
  });

  test("a narrow browser window with a mouse can't (the phone layout)", () => {
    expect(canMoveCards({ canEdit: true, desktop: false, finePointer: true })).toBe(false);
  });

  test("viewers never can", () => {
    expect(canMoveCards({ canEdit: false, desktop: true, finePointer: true })).toBe(false);
  });
});
