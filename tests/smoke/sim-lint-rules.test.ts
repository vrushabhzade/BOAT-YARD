import { fileURLToPath } from 'node:url';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

// Requirement 4.7: the Simulation must not use wall-clock time, randomness or
// platform APIs. The ESLint config enforces this for src/shared/sim/**.
const root = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd: root });

const RESTRICTION_RULES = [
  'no-restricted-globals',
  'no-restricted-properties',
] as const;

async function restrictionRulesFor(
  relativePath: string,
): Promise<Partial<Linter.RulesRecord>> {
  const config: Linter.Config = await eslint.calculateConfigForFile(relativePath);
  const rules = config.rules ?? {};
  return Object.fromEntries(
    RESTRICTION_RULES.filter((r) => r in rules).map((r) => [r, rules[r]]),
  );
}

const PROBE = [
  'export const banned = [',
  '  Math.random(),',
  '  Math.sin(1),',
  '  Math.cos(1),',
  '  Math.tan(1),',
  '  Math.atan2(1, 2),',
  '  Math.pow(2, 3),',
  '  Date.now(),',
  '  performance.now(),',
  '  window,',
  '  globalThis,',
  '  fetch,',
  '];',
  'export const allowed = Math.trunc(7 / 2) + Math.abs(-1) + Math.max(1, 2);',
].join('\n');

describe('ESLint override for src/shared/sim/**', () => {
  it('applies the restriction rules to sim files only', async () => {
    const simRules = await restrictionRulesFor('src/shared/sim/probe.ts');
    expect(Object.keys(simRules).sort()).toEqual([...RESTRICTION_RULES].sort());

    const otherShared = await restrictionRulesFor('src/shared/api.ts');
    expect(otherShared).toEqual({});
  });

  it('reports every banned API and nothing else', async () => {
    const simRules = await restrictionRulesFor('src/shared/sim/probe.ts');

    // Lint the probe with only the sim restriction rules, so the check does not
    // need a type-aware TypeScript program containing the probe file.
    const probeLinter = new ESLint({
      cwd: root,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ['**/*.ts'],
          languageOptions: { parser: tseslint.parser },
          rules: simRules,
        },
      ],
    });
    const [result] = await probeLinter.lintText(PROBE, {
      filePath: 'src/shared/sim/probe.ts',
    });
    const messages = result?.messages ?? [];

    expect(messages.every((m) => m.severity === 2)).toBe(true);
    const byRule = (rule: string) =>
      messages.filter((m) => m.ruleId === rule).map((m) => m.line);
    // Lines 2-7 are the six Math calls, lines 8-12 the five globals.
    expect(byRule('no-restricted-properties')).toEqual([2, 3, 4, 5, 6, 7]);
    expect(byRule('no-restricted-globals')).toEqual([8, 9, 10, 11, 12]);
    expect(messages).toHaveLength(11);
  });
});
