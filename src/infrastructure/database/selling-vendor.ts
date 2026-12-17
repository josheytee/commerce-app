import { Op, Transaction, literal } from 'sequelize';
import { VendorModel } from './models/vendor.model';

/**
 * A vendor sells only while its status is 'active' (set by platform
 * verification, see AdminVendorService). Pending, rejected, suspended
 * and inactive vendors' products are hidden and can't be bought.
 */
export const SELLING_VENDOR_STATUS = 'active';

/** Products where condition: vendor_id is one of the selling vendors. */
export function sellingVendorIds(): Record<symbol, unknown> {
  return {
    [Op.in]: literal(
      `(SELECT "id" FROM "vendors" WHERE "status" = '${SELLING_VENDOR_STATUS}' AND "deleted_at" IS NULL)`,
    ),
  };
}

export async function vendorCanSell(
  vendorId: number | null | undefined,
  transaction?: Transaction,
): Promise<boolean> {
  if (!vendorId) return false;
  const vendor = await VendorModel.findByPk(vendorId, {
    attributes: ['id', 'status'],
    transaction,
  });
  return vendor?.status === SELLING_VENDOR_STATUS;
}
