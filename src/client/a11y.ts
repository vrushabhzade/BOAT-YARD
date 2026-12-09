import { TEXT_PAIRS } from './canvas/palette';

// Accessibility helpers (Req 22.5): WCAG 2.x relative luminance and contrast
// ratio, and the list of text colour pairs the screens use. The Tailwind
// classes in screens/*.tsx and screens/ui.ts must use these colours, because
// Tailwind only generates classes it finds written out in the source.

export const MIN_TEXT_CONTRAST = 4.5;

export type Rgb = { r: number; g: number; b: number };

export type TextPair = { name: string; fg: string; bg: string };

/** Parses `#rgb` or `#rrggbb`; null for anything else. */
export function parseHex(hex: string): Rgb | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  const digits = match?.[1];
  if (digits === undefined) return null;
  const full =
    digits.length === 3
      ? digits
          .split('')
          .map((d) => d + d)
          .join('')
      : digits;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
  );
}

/** WCAG contrast ratio of two hex colours (1 to 21); NaN if either is not a hex colour. */
export function contrastRatio(fg: string, bg: string): number {
  const a = parseHex(fg);
  const b = parseHex(bg);
  if (a === null || b === null) return Number.NaN;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Colours used for text and its backgrounds in the DOM screens. */
export const UI_COLORS = Object.freeze({
  ink: '#2b2118',
  paper: '#fffaf0',
  card: '#fff4e0',
  success: '#e7f6ea',
  ownRow: '#e3eefa',
  primary: '#1d5f99',
  primaryHover: '#174d7c',
  disabled: '#a7b4c2',
  danger: '#b3261e',
  placeholder: '#6b5a4a',
});

/** Every DOM text pair; each must reach MIN_TEXT_CONTRAST. */
export const UI_TEXT_PAIRS: readonly TextPair[] = Object.freeze([
  { name: 'body text on paper', fg: UI_COLORS.ink, bg: UI_COLORS.paper },
  { name: 'text on cards and hints', fg: UI_COLORS.ink, bg: UI_COLORS.card },
  { name: 'text on the success card', fg: UI_COLORS.ink, bg: UI_COLORS.success },
  { name: 'own leaderboard row', fg: UI_COLORS.ink, bg: UI_COLORS.ownRow },
  { name: 'primary button', fg: UI_COLORS.paper, bg: UI_COLORS.primary },
  { name: 'primary button hover', fg: UI_COLORS.paper, bg: UI_COLORS.primaryHover },
  { name: 'disabled Launch', fg: UI_COLORS.ink, bg: UI_COLORS.disabled },
  { name: 'danger button', fg: UI_COLORS.paper, bg: UI_COLORS.danger },
  { name: 'name field placeholder', fg: UI_COLORS.placeholder, bg: UI_COLORS.paper },
  { name: 'blue text on paper', fg: UI_COLORS.primary, bg: UI_COLORS.paper },
]);

/** Canvas and DOM text pairs together, for the contrast check. */
export const ALL_TEXT_PAIRS: readonly TextPair[] = Object.freeze([
  ...TEXT_PAIRS,
  ...UI_TEXT_PAIRS,
]);
