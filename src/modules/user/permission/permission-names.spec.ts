import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { OWNER_ROLE_ID } from './permissions.guard';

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

describe('system permission names', () => {
  const root = join(__dirname, '../../..');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const catalogue = require(join(root, 'infrastructure/database/system-roles.js'));
  const names = new Set<string>(catalogue.PERMISSIONS.map((p: { name: string }) => p.name));

  it('provisions every permission a route checks, and no others', () => {
    expect([...names].sort()).toEqual([...checkedNames(root)].sort());
  });

  it('grants only permissions that exist', () => {
    const granted = new Set(Object.values(catalogue.ROLE_PERMISSIONS as Record<string, string[]>).flat());
    expect([...granted].filter((n) => !names.has(n))).toEqual([]);
  });

  it('keeps the owner role id the guard uses', () => {
    expect(catalogue.OWNER_ROLE_ID).toBe(OWNER_ROLE_ID);
    expect(catalogue.ROLES.find((r: { id: number }) => r.id === OWNER_ROLE_ID)?.name).toBe('vendor_owner');
  });
});
