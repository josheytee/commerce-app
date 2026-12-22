import { Op, Transaction, literal } from 'sequelize';
import { VendorModel } from './models/vendor.model';
import { clientVendorScope } from '../../shared/logging/request-context';

/**
 * A vendor sells only while its status is 'active' (set by platform
 * verification, see AdminVendorService). Pending, rejected, suspended
 * and inactive vendors' products are hidden and can't be bought.
 */
export const SELLING_VENDOR_STATUS = 'active';

/**
 * Products where condition: vendor_id is one of the selling vendors, or
 * only the calling API client's vendor when it is a vendor's client.
 */
export function sellingVendorIds(): Record<symbol, unknown> {
  const scope = clientVendorScope();
  const only = scope === undefined ? '' : ` AND "id" = ${Number(scope)}`;
  return {
    [Op.in]: literal(
      `(SELECT "id" FROM "vendors" WHERE "status" = '${SELLING_VENDOR_STATUS}' AND "deleted_at" IS NULL${only})`,
    ),
  };
}

export async function vendorCanSell(
  vendorId: number | null | undefined,
  transaction?: Transaction,
): Promise<boolean> {
  if (!vendorId) return false;
  const scope = clientVendorScope();
  if (scope !== undefined && Number(vendorId) !== scope) return false;
  const vendor = await VendorModel.findByPk(vendorId, {
    attributes: ['id', 'status'],
    transaction,
  });
  return vendor?.status === SELLING_VENDOR_STATUS;
}

/**
 * A store sells only while its status is 'active'. 'inactive' is the
 * vendor's own "Closed for now" switch; 'suspended' is set by the platform.
 * Either way its products are hidden and can't be bought or booked.
 */
export const SELLING_STORE_STATUS = 'active';

/**
 * Products where condition: the product's store is open (active and not
 * deleted).
 */
export function sellingStoreIds(only?: number): Record<symbol, unknown> {
  const open = {
    [Op.in]: literal(
      `(SELECT "id" FROM "stores" WHERE "status" = '${SELLING_STORE_STATUS}' AND "deleted_at" IS NULL)`,
    ),
  };
  return only === undefined ? open : { ...open, [Op.eq]: only };
}

/** The product-level part of "can be sold": not taken down by staff. */
export const NOT_REMOVED = { removed_at: null } as const;

/** False unless the store is open (active): not closed by the vendor or suspended. */
export async function storeCanSell(
  storeId: number | null | undefined,
  transaction?: Transaction,
): Promise<boolean> {
  if (!storeId) return true; // products without a store are gated elsewhere
  const rows = (await VendorModel.sequelize!.query(
    `SELECT "status" FROM "stores" WHERE "id" = :id AND "deleted_at" IS NULL`,
    { replacements: { id: storeId }, type: 'SELECT', transaction } as any,
  )) as unknown as Array<{ status: string }>;
  return !!rows[0] && rows[0].status === SELLING_STORE_STATUS;
}

/**
 * Everything the platform decides about whether a product can be bought:
 * its vendor sells, its store is open and staff haven't taken it
 * down. (Published/active is the vendor's own choice, checked by callers.)
 */
export async function productCanSell(
  product: { vendor_id?: number | null; store_id?: number | null; removed_at?: Date | null } | null | undefined,
  transaction?: Transaction,
): Promise<boolean> {
  if (!product || product.removed_at) return false;
  return (await vendorCanSell(product.vendor_id, transaction)) && (await storeCanSell(product.store_id, transaction));
}
