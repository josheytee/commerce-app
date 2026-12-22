// Is a business, or one of its products, on the storefront right now, and if
// not, why. Shop Admin shows this next to each public link so a vendor never
// shares a link that leads to "not found". Mirrors the storefront's own
// rules (selling-vendor.ts and the storefront products service).
import { QueryTypes } from 'sequelize';
import { VendorModel } from 'src/infrastructure/database/models';
import { SELLING_VENDOR_STATUS } from 'src/infrastructure/database/selling-vendor';
import {
  productPublicPath,
  storePublicPath,
  vendorPublicPath,
} from './public-slug';

export interface PublicLink {
  /** Path on the storefront, e.g. /product/red-dress. */
  path: string;
  /** Shoppers can open it now. */
  is_public: boolean;
  /** Why not, in words the vendor understands. Null when public. */
  reason: string | null;
}

const VENDOR_REASONS: Record<string, string> = {
  pending: 'Your business is waiting for verification by Ojalanta.',
  rejected: 'Ojalanta has not verified your business yet.',
  suspended: 'Ojalanta suspended your business.',
  inactive: 'Your business is switched off.',
};

const vendorReason = (status: string | null | undefined) =>
  status === SELLING_VENDOR_STATUS
    ? null
    : (VENDOR_REASONS[status ?? ''] ?? 'Your business is not selling yet.');

// Mirrors storeCanSell: only an active store sells. (Undefined: no store.)
const storeReason = (status: string | null | undefined, which: string) =>
  status === 'suspended'
    ? `Ojalanta suspended ${which}.`
    : status === 'inactive'
      ? `You closed ${which} for now.`
      : null;

export function vendorPublicLink(vendor: {
  slug: string;
  status: string;
}): PublicLink {
  const reason = vendorReason(vendor.status);
  return { path: vendorPublicPath(vendor.slug), is_public: !reason, reason };
}

/** A branch store: the shop page showing that store. */
export function storePublicLink(
  vendor: { slug: string; status: string },
  store: { slug: string; status: string },
): PublicLink {
  const reason =
    vendorReason(vendor.status) ?? storeReason(store.status, 'this store');
  return {
    path: storePublicPath(vendor.slug, store.slug),
    is_public: !reason,
    reason,
  };
}

type ProductLike = {
  slug: string;
  product_type?: string | null;
  status?: string | null;
  is_active?: boolean | null;
  removed_at?: Date | string | null;
  store_id?: number | null;
  deleted_at?: Date | string | null;
  deletedAt?: Date | string | null;
};

function productReason(
  p: ProductLike,
  vendorStatus: string | null | undefined,
  storeStatus: string | null | undefined,
) {
  if (p.deleted_at || p.deletedAt) return 'It was deleted.';
  if (p.removed_at) return 'Ojalanta took it down.';
  const vendor = vendorReason(vendorStatus);
  if (vendor) return vendor;
  const store = storeReason(storeStatus, 'its store');
  if (store) return store;
  if (p.status !== 'published')
    return p.status === 'draft'
      ? 'It is a draft. Publish it to share it.'
      : 'It is not published.';
  if (p.is_active === false) return 'It is switched off.';
  return null;
}

export function productPublicLink(
  p: ProductLike,
  vendorStatus: string | null | undefined,
  storeStatus: string | null | undefined,
): PublicLink {
  const reason = productReason(p, vendorStatus, storeStatus);
  return {
    path: productPublicPath({ slug: p.slug, product_type: p.product_type }),
    is_public: !reason,
    reason,
  };
}

/** Adds `public_link` to a vendor's products, with one query for statuses. */
export async function withProductPublicLinks<T extends ProductLike>(
  vendorId: number,
  products: T[],
): Promise<Array<Record<string, unknown>>> {
  const storeIds = [
    ...new Set(
      products.map((p) => p.store_id).filter((id): id is number => !!id),
    ),
  ];
  const [vendorRows, storeRows] = await Promise.all([
    VendorModel.sequelize!.query<{ status: string }>(
      'SELECT status FROM vendors WHERE id = :vendorId',
      {
        replacements: { vendorId },
        type: QueryTypes.SELECT,
      },
    ),
    storeIds.length
      ? VendorModel.sequelize!.query<{ id: number; status: string }>(
          'SELECT id, status FROM stores WHERE id IN (:storeIds)',
          {
            replacements: { storeIds },
            type: QueryTypes.SELECT,
          },
        )
      : Promise.resolve([] as Array<{ id: number; status: string }>),
  ]);
  const vendorStatus = vendorRows[0]?.status;
  const storeStatus = new Map(storeRows.map((s) => [Number(s.id), s.status]));
  return products.map((p) => {
    const json =
      typeof (p as any).toJSON === 'function' ? (p as any).toJSON() : { ...p };
    return {
      ...json,
      public_link: productPublicLink(
        p,
        vendorStatus,
        storeStatus.get(Number(p.store_id)),
      ),
    };
  });
}
