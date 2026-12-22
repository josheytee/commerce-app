// Public addresses: the slugs in /vendor/<slug>, /product/<slug>,
// /service/<slug> and ?store=<slug>. The server makes them, keeps them unique
// and remembers earlier ones so links people already shared keep working.
import { QueryTypes, Sequelize, Transaction } from 'sequelize';
import { VendorModel } from 'src/infrastructure/database/models';

export type SlugResource = 'vendor' | 'store' | 'product';

const TABLES: Record<SlugResource, { table: string; liveOnly: boolean }> = {
  // Vendor and store slugs stay taken after a delete (their unique indexes
  // cover every row); a deleted product frees its slug.
  vendor: { table: 'vendors', liveOnly: false },
  store: { table: 'stores', liveOnly: false },
  product: { table: 'products', liveOnly: true },
};

const MAX_LENGTH = 80;

/** "Àdùnní's Kitchen & Bar!" → "adunnis-kitchen-bar". Empty when nothing is left. */
export function toSlug(text: string | null | undefined): string {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/-+$/g, '');
}

const db = (): Sequelize => VendorModel.sequelize!;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A free slug from `wanted` (or `fallback` when `wanted` makes no slug):
 * the slug itself, else slug-2, slug-3... `excludeId` is the resource being
 * renamed, so keeping its own slug is not a clash.
 */
export async function claimSlug(
  kind: SlugResource,
  wanted: string | null | undefined,
  fallback: string,
  opts: { excludeId?: number; transaction?: Transaction } = {},
): Promise<string> {
  const base = toSlug(wanted) || toSlug(fallback) || kind;
  const { table, liveOnly } = TABLES[kind];
  const rows = await db().query<{ slug: string }>(
    `SELECT slug FROM ${table}
     WHERE (slug = :base OR slug ~ :pattern)
       ${liveOnly ? 'AND deleted_at IS NULL' : ''}
       ${opts.excludeId ? 'AND id <> :excludeId' : ''}`,
    {
      replacements: {
        base,
        pattern: `^${escapeRegex(base)}-[0-9]+$`,
        excludeId: opts.excludeId ?? 0,
      },
      type: QueryTypes.SELECT,
      transaction: opts.transaction,
    },
  );
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, MAX_LENGTH - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * After a rename: the old slug now leads to this resource, and the new one
 * is no longer anyone's old slug (a live slug always wins).
 */
export async function recordSlugChange(
  kind: SlugResource,
  id: number,
  oldSlug: string | null | undefined,
  newSlug: string,
  transaction?: Transaction,
): Promise<void> {
  await db().query(
    'DELETE FROM slug_redirects WHERE resource_type = :kind AND old_slug = :newSlug',
    {
      replacements: { kind, newSlug },
      transaction,
    },
  );
  if (!oldSlug || oldSlug === newSlug) return;
  await db().query(
    `INSERT INTO slug_redirects (resource_type, old_slug, resource_id, created_at)
     VALUES (:kind, :oldSlug, :id, NOW())
     ON CONFLICT (resource_type, old_slug) DO UPDATE SET resource_id = EXCLUDED.resource_id, created_at = NOW()`,
    { replacements: { kind, oldSlug, id }, transaction },
  );
}

/** A newly created resource takes over a slug that used to point elsewhere. */
export async function releaseOldSlug(
  kind: SlugResource,
  slug: string,
  transaction?: Transaction,
): Promise<void> {
  await recordSlugChange(kind, 0, null, slug, transaction);
}

/** The resource an earlier slug now belongs to, if any. */
export async function resolveOldSlug(
  kind: SlugResource,
  slug: string,
): Promise<number | null> {
  const [row] = await db().query<{ resource_id: number }>(
    'SELECT resource_id FROM slug_redirects WHERE resource_type = :kind AND old_slug = :slug LIMIT 1',
    { replacements: { kind, slug }, type: QueryTypes.SELECT },
  );
  return row?.resource_id ?? null;
}

// ---- Canonical paths (the storefront adds its own origin) ----

export const vendorPublicPath = (slug: string) =>
  `/vendor/${encodeURIComponent(slug)}`;

export const productPublicPath = (p: {
  slug: string;
  product_type?: string | null;
}) =>
  `/${p.product_type === 'service' ? 'service' : 'product'}/${encodeURIComponent(p.slug)}`;

/** A branch store: its business's shop, showing that store. */
export const storePublicPath = (vendorSlug: string, storeSlug: string) =>
  `${vendorPublicPath(vendorSlug)}?store=${encodeURIComponent(storeSlug)}`;

// ---- A shop link the vendor picks ----

export const SHOP_SLUG_MIN = 3;

export interface ShopSlugCheck {
  /** What the address becomes, cleaned: "Mama Put!" → "mama-put". */
  slug: string;
  available: boolean;
  /** It is already this business's link. */
  is_current: boolean;
  /** Why it can't be used, in words the vendor understands. */
  reason: string | null;
  /** A free one close to it, when it is taken. */
  suggestion: string | null;
}

/**
 * Can this business use `wanted` as its shop link? Unlike claimSlug, a
 * vendor who picks a link is told it is taken, never given "-2" silently.
 * Taken means another business has it now, or had it: old links people
 * shared still lead there, so it isn't handed to someone else.
 */
export async function checkVendorSlug(
  vendorId: number,
  wanted: string | null | undefined,
  transaction?: Transaction,
): Promise<ShopSlugCheck> {
  const slug = toSlug(wanted);
  const refuse = (reason: string): ShopSlugCheck => ({
    slug,
    available: false,
    is_current: false,
    reason,
    suggestion: null,
  });
  if (slug.length < SHOP_SLUG_MIN)
    return refuse(`Use at least ${SHOP_SLUG_MIN} letters or numbers.`);
  // /vendor/<number> opens a business by its id
  if (/^[0-9]+$/.test(slug)) return refuse('Include at least one letter.');

  const current = await VendorModel.findByPk(vendorId, {
    attributes: ['id', 'slug'],
    transaction,
  });
  if (current?.slug === slug)
    return {
      slug,
      available: true,
      is_current: true,
      reason: null,
      suggestion: null,
    };

  const rows = await db().query<{ slug: string }>(
    `SELECT slug FROM vendors
       WHERE (slug = :base OR slug ~ :pattern) AND id <> :id
     UNION
     SELECT old_slug AS slug FROM slug_redirects
       WHERE resource_type = 'vendor' AND (old_slug = :base OR old_slug ~ :pattern)
         AND resource_id NOT IN (:id, 0)`,
    {
      replacements: {
        base: slug,
        pattern: `^${escapeRegex(slug)}-[0-9]+$`,
        id: vendorId,
      },
      type: QueryTypes.SELECT,
      transaction,
    },
  );
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(slug))
    return {
      slug,
      available: true,
      is_current: false,
      reason: null,
      suggestion: null,
    };
  let suggestion: string | null = null;
  for (let n = 2; n < 1000 && !suggestion; n++) {
    const candidate = `${slug.slice(0, MAX_LENGTH - String(n).length - 1)}-${n}`;
    if (!taken.has(candidate)) suggestion = candidate;
  }
  return {
    slug,
    available: false,
    is_current: false,
    reason: 'Another business uses this link.',
    suggestion,
  };
}
