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
