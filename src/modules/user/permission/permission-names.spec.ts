import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

/** Every name passed to @Permissions(...) in the source. */
function checkedNames(dir: string, out = new Set<string>()): Set<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) checkedNames(path, out);
    else if (path.endsWith('.ts') && !path.endsWith('.spec.ts')) {
      for (const call of readFileSync(path, 'utf8').matchAll(/@Permissions\(([^)]*)\)/g)) {
        for (const name of call[1].matchAll(/'([^']+)'/g)) out.add(name[1]);
      }
    }
  }
  return out;
}

describe('seeded permission names', () => {
  const root = join(__dirname, '../../..');
  const seeders = join(root, 'infrastructure/database/seeders');
  const seeded = readFileSync(join(seeders, '20260302000002-role-data.js'), 'utf8');
  const seededNames = new Set([...seeded.matchAll(/permission\(\d+, '([^']+)'/g)].map((m) => m[1]));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ROLE_PERMISSIONS } = require(join(seeders, '20260302043003-member-permissions-data.js'));

  it('creates every permission a route checks, and no others', () => {
    expect([...seededNames].sort()).toEqual([...checkedNames(root)].sort());
  });

  it('grants only permissions that exist', () => {
    const granted = new Set(Object.values(ROLE_PERMISSIONS as Record<string, string[]>).flat());
    expect([...granted].filter((n) => !seededNames.has(n))).toEqual([]);
  });
});
