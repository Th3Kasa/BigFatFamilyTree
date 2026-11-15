/**
 * Who may drag cards sideways on the full tree: editors at a computer only.
 * On phones and tablets a one-finger drag that starts on a card moved the
 * card by accident; now a drag anywhere moves the map there. Adding and
 * editing people is unaffected.
 *
 * This is a screen rule, not a permission: the server can't tell devices
 * apart, and database policies still decide who may edit at all.
 */
export function canMoveCards({ canEdit, desktop, finePointer }: {
  canEdit: boolean;
  /** At least 768px wide. */
  desktop: boolean;
  /** A mouse or trackpad: `(hover: hover) and (pointer: fine)`. */
  finePointer: boolean;
}): boolean {
  return canEdit && desktop && finePointer;
}
