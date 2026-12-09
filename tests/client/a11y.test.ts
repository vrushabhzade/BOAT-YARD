import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALL_TEXT_PAIRS,
  contrastRatio,
  MIN_TEXT_CONTRAST,
  parseHex,
  type TextPair,
} from '../../src/client/a11y';

// Contrast of the palette text pairs (Req 22.5) and the minimum text sizes
// in the Client sources (Req 22.4).

describe('contrastRatio', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#fff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });

  it('is symmetric and NaN for non-hex colours', () => {
    expect(contrastRatio('#1d5f99', '#fffaf0')).toBeCloseTo(
      contrastRatio('#fffaf0', '#1d5f99'),
      10
    );
    expect(parseHex('rgba(0,0,0,1)')).toBeNull();
    expect(Number.isNaN(contrastRatio('red', '#ffffff'))).toBe(true);
  });
});

describe('palette text pairs (Req 22.5)', () => {
  it.each(ALL_TEXT_PAIRS.map((pair): [string, TextPair] => [pair.name, pair]))(
    '%s reaches 4.5:1',
    (_name, pair) => {
      expect(contrastRatio(pair.fg, pair.bg)).toBeGreaterThanOrEqual(
        MIN_TEXT_CONTRAST
      );
    }
  );
});

const CLIENT_DIR = fileURLToPath(new URL('../../src/client', import.meta.url));

function clientSources(): { file: string; text: string }[] {
  return readdirSync(CLIENT_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(tsx?|css|html)$/.test(file))
    .map((file) => ({
      file,
      text: readFileSync(join(CLIENT_DIR, file), 'utf8'),
    }));
}

describe('text sizes (Req 22.4)', () => {
  it('uses no Tailwind text size below 14 px', () => {
    // text-xs is 12 px; text-sm (14 px) is the smallest allowed size.
    const tooSmall = /\btext-(?:xs|\[(?:\d|1[0-3])(?:\.\d+)?px\])/;
    const offenders = clientSources()
      .filter(({ text }) => tooSmall.test(text))
      .map(({ file }) => file);
    expect(offenders).toStrictEqual([]);
  });

  it('gives every screen a 16 px body text base', () => {
    const ui = clientSources().find(({ file }) =>
      file.replace(/\\/g, '/').endsWith('screens/ui.ts')
    );
    expect(ui?.text).toMatch(/export const SCREEN =[^;]*\btext-base\b/);
  });
});
