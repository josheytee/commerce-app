import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Op } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, CategoryModel, VendorModel } from 'src/infrastructure';
import { PlatformSettingModel } from 'src/infrastructure/database/models/platform-setting.model';
import type { AdminActor } from 'src/modules/admin/vendors/admin-vendor.service';
import { FeeBearer, koboStr, priceOrder } from './financial-calculator';
import {
  FEE_SETTINGS_KEY,
  FeeSettings,
  commissionRateOf,
  defaultFeeSettings,
  isTaxable,
  loadFeeSettings,
  normaliseFeeSettings,
  platformFeeBearerFor,
} from './fee-settings';

/** A ₦10,000 order (no delivery), to show a vendor what the settings mean for them. */
const EXAMPLE_SUBTOTAL = 10_000;

@Injectable()
export class FeeSettingsService {
  constructor(private readonly sequelize: Sequelize) {}

  /** Staff: the settings in force, and whether they are still the defaults. */
  async get() {
    const row = await PlatformSettingModel.findOne({ where: { key: FEE_SETTINGS_KEY } });
    return {
      settings: await loadFeeSettings(),
      defaults: defaultFeeSettings(),
      is_default: !row,
      updated_at: row?.updated_at ?? null,
      updated_by: row?.updated_by ?? null,
    };
  }

  /**
   * Staff: change the settings (any part; the rest is kept). Applies to
   * orders placed from now on. Vendors' own commission rates outside a new
   * range are left as they are, and listed so staff can review them.
   */
  async update(patch: Partial<Record<keyof FeeSettings, unknown>>, actor: AdminActor) {
    const result = await this.sequelize.transaction(async (transaction) => {
      const row = await PlatformSettingModel.findOne({
        where: { key: FEE_SETTINGS_KEY },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const before = row ? normaliseFeeSettings(row.value) : defaultFeeSettings();
      const merged = {
        platform_fee: { ...before.platform_fee, ...((patch.platform_fee as object) ?? {}) },
        vat: { ...before.vat, ...((patch.vat as object) ?? {}) },
        service_charge: { ...before.service_charge, ...((patch.service_charge as object) ?? {}) },
      };
      const next = normaliseFeeSettings(merged, before);

      if (next.vat.exempt_category_ids.length) {
        const found = await CategoryModel.count({ where: { id: next.vat.exempt_category_ids }, transaction });
        if (found !== next.vat.exempt_category_ids.length) {
          throw new BadRequestException('vat.exempt_category_ids: unknown category');
        }
      }

      if (row) await row.update({ value: next as any, updated_by: actor.userId }, { transaction });
      else {
        await PlatformSettingModel.create(
          { key: FEE_SETTINGS_KEY, value: next as any, updated_by: actor.userId } as any,
          { transaction },
        );
      }
      await AuditLogModel.create(
        {
          user_id: actor.userId,
          action: 'platform.fee_settings',
          entity: 'platform_settings',
          entity_id: 0,
          ip_address: actor.ip?.slice(0, 45),
          user_agent: actor.userAgent,
          old_values: before,
          new_values: next,
        } as any,
        { transaction },
      );
      return next;
    });

    const outOfRange = await VendorModel.findAll({
      attributes: ['id', 'business_name', 'commission_rate'],
      where: {
        commission_rate: {
          [Op.ne]: null,
          [Op.or]: [{ [Op.lt]: result.platform_fee.min_rate }, { [Op.gt]: result.platform_fee.max_rate }],
        },
      } as any,
      order: [['id', 'ASC']],
      limit: 100,
    });
    return {
      ...(await this.get()),
      vendors_outside_range: outOfRange.map((v) => ({
        id: v.id,
        business_name: v.business_name,
        commission_rate: Number(v.commission_rate),
      })),
    };
  }

  /** A vendor's fees, VAT and service charge as they apply to their next orders. */
  async forVendor(vendorId: number) {
    const vendor = await VendorModel.findByPk(vendorId, {
      attributes: ['id', 'commission_rate', 'platform_fee_bearer', 'category_id'],
    });
    if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
    const fees = await loadFeeSettings();
    const rate = commissionRateOf(fees, vendor);
    const bearer = platformFeeBearerFor(fees, vendor);
    const categoryExempt = !!vendor.category_id && fees.vat.exempt_category_ids.includes(vendor.category_id);

    const example = (b: FeeBearer) => {
      const c = priceOrder({
        lines: [{ unitPrice: EXAMPLE_SUBTOTAL, quantity: 1, taxable: isTaxable(fees, 'simple', vendor.category_id) }],
        vatRate: fees.vat.rate,
        commissionRate: rate,
        shipping: 0,
        platformFeeBearer: b,
        serviceCharge: fees.service_charge.enabled ? fees.service_charge : null,
      });
      return {
        platform_fee_bearer: b,
        subtotal: koboStr(c.subtotal),
        vat: koboStr(c.tax),
        platform_fee: koboStr(c.platformFee),
        service_charge: koboStr(c.serviceCharge),
        customer_pays: koboStr(c.total),
        you_earn: koboStr(c.vendorEarnings),
      };
    };

    return {
      platform_fee: {
        rate,
        own_rate: vendor.commission_rate === null ? null : Number(vendor.commission_rate),
        bearer,
        chosen_bearer: vendor.platform_fee_bearer,
        default_bearer: fees.platform_fee.default_bearer,
        vendor_can_choose: fees.platform_fee.vendor_can_choose,
      },
      vat: {
        rate: fees.vat.rate,
        exempt_product_kinds: fees.vat.exempt_product_kinds,
        your_category_exempt: categoryExempt,
      },
      service_charge: { ...fees.service_charge },
      /** What a ₦10,000 order (physical, no delivery) looks like under each choice. */
      examples: fees.platform_fee.vendor_can_choose ? [example('vendor'), example('customer')] : [example(bearer)],
    };
  }

  /** Owner: choose who pays the platform fee on future orders (null: the platform default). */
  async setVendorBearer(vendorId: number, bearer: FeeBearer | null, userId: number) {
    const fees = await loadFeeSettings();
    if (!fees.platform_fee.vendor_can_choose) {
      throw new ForbiddenException('Ojalanta sets who pays the platform fee for now');
    }
    await this.sequelize.transaction(async (transaction) => {
      const vendor = await VendorModel.findByPk(vendorId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!vendor) throw new NotFoundException(`Vendor ${vendorId} not found`);
      const before = vendor.platform_fee_bearer;
      if (before === bearer) return;
      await vendor.update({ platform_fee_bearer: bearer } as any, { transaction });
      await AuditLogModel.create(
        {
          user_id: userId,
          action: 'vendor.platform_fee_bearer',
          entity: 'vendor',
          entity_id: vendorId,
          old_values: { platform_fee_bearer: before },
          new_values: { platform_fee_bearer: bearer },
        } as any,
        { transaction },
      );
    });
    return this.forVendor(vendorId);
  }
}
