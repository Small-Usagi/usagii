/** Leading icon tile for the top-level setting rows of the Settings mock. */
import { CircleCheck, type Sun } from '../../primitives/icon';

export type RowGlyph = typeof Sun;

export const rowIcon = (Glyph: RowGlyph) => (
  <span class="ura-set-row-icon">
    <Glyph class="stroke-icon w-4 h-4" aria-hidden="true" />
  </span>
);

/** "Signed in" as part of a status line. */
export const SignedIn = () => (
  <span class="ura-set-signed-in">
    <CircleCheck class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
    Signed in
  </span>
);
