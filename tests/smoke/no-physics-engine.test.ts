import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Requirement 4.9: the Simulation is written without a third-party physics engine.
const BANNED = ['matter-js', 'planck', 'box2d', 'cannon', 'rapier'];

type PackageJson = Partial<
  Record<
    | 'dependencies'
    | 'devDependencies'
    | 'optionalDependencies'
    | 'peerDependencies',
    Record<string, string>
  >
>;

const pkgPath = fileURLToPath(new URL('../../package.json', import.meta.url));
const pkg: PackageJson = JSON.parse(readFileSync(pkgPath, 'utf8'));

const allDependencyNames = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.devDependencies ?? {}),
  ...Object.keys(pkg.optionalDependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {}),
];

describe('package.json', () => {
  it('lists dependencies to check', () => {
    expect(allDependencyNames.length).toBeGreaterThan(0);
  });

  it('has no physics-engine dependency', () => {
    const offending = allDependencyNames.filter((name) =>
      BANNED.some((banned) => name.toLowerCase().includes(banned)),
    );
    expect(offending).toEqual([]);
  });
});
