/**
 * Platform fee, VAT and service charge settings (platform_settings key
 * `fees`). Staff change them in Shop Admin; checkout reads them for every
 * new order and records what it applied on the order, so a change never
 * touches an order already placed.
 *
 * Until staff save anything, the defaults below apply. They match how
 * checkout worked before these settings existed.
 */
import { BadRequestException } from '@nestjs/common';
import { Transaction } from 'sequelize';
import { platformCommissionRate } from 'src/infrastructure/database/commission';
import { PlatformSettingModel } from 'src/infrastructure/database/models/platform-setting.model';
import { FeeBearer } from './financial-calculator';

export const FEE_SETTINGS_KEY = 'fees';

/** What a product is, for VAT: shipped goods, downloads, or services. */
export type ProductKind = 'physical' | 'digital' | 'service';
export const PRODUCT_KINDS: ProductKind[] = ['physical', 'digital', 'service'];

export interface FeeSettings {
  platform_fee: {
    /** Commission for vendors without their own rate (fraction of the subtotal). */
    default_rate: number;
    /** Range staff may set a vendor's own rate in. */
    min_rate: number;
    max_rate: number;
    /** Who pays the fee when the vendor hasn't chosen. */
    default_bearer: FeeBearer;
    /** Whether vendors may choose who pays it. */
    vendor_can_choose: boolean;
  };
  vat: {
    /** VAT rate (fraction). */
    rate: number;
    /** Product kinds that carry no VAT. */
    exempt_product_kinds: ProductKind[];
    /** Vendor business categories whose sales carry no VAT. */
    exempt_category_ids: number[];
  };
  service_charge: {
    enabled: boolean;
    /** Fraction of the order subtotal. */
    rate: number;
    /** Naira per order, on top of the rate. */
    fixed: number;
    /** Who pays it. */
    bearer: FeeBearer;
  };
}

export function defaultFeeSettings(): FeeSettings {
  return {
    platform_fee: {
      default_rate: platformCommissionRate(),
      min_rate: 0,
      max_rate: 0.5,
      default_bearer: 'vendor',
      vendor_can_choose: false,
    },
    vat: { rate: 0.075, exempt_product_kinds: [], exempt_category_ids: [] },
    service_charge: { enabled: false, rate: 0, fixed: 0, bearer: 'customer' },
  };
}

const isBearer = (v: unknown): v is FeeBearer => v === 'vendor' || v === 'customer';
const isRate = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
/** Rates are stored with at most four decimals (0.0750 = 7.5%), as on orders. */
const rate4 = (v: number) => Math.round(v * 10_000) / 10_000;

/**
 * Merge a stored or submitted value over the defaults and check it. Throws
 * a 400 that names the field for anything out of range.
 */
export function normaliseFeeSettings(input: unknown, base: FeeSettings = defaultFeeSettings()): FeeSettings {
  const src = (input && typeof input === 'object' ? input : {}) as any;
  const pf = { ...base.platform_fee, ...(src.platform_fee ?? {}) };
  const vat = { ...base.vat, ...(src.vat ?? {}) };
  const sc = { ...base.service_charge, ...(src.service_charge ?? {}) };
  const bad = (field: string, why: string) => {
    throw new BadRequestException(`${field}: ${why}`);
  };

  for (const k of ['default_rate', 'min_rate', 'max_rate'] as const) {
    if (!isRate(pf[k])) bad(`platform_fee.${k}`, 'must be a fraction between 0 and 1');
    pf[k] = rate4(pf[k]);
  }
  if (pf.min_rate > pf.max_rate) bad('platform_fee.min_rate', 'must not be above max_rate');
  if (pf.default_rate < pf.min_rate || pf.default_rate > pf.max_rate) {
    bad('platform_fee.default_rate', 'must be within min_rate and max_rate');
  }
  if (!isBearer(pf.default_bearer)) bad('platform_fee.default_bearer', "must be 'vendor' or 'customer'");
  if (typeof pf.vendor_can_choose !== 'boolean') bad('platform_fee.vendor_can_choose', 'must be true or false');

  if (!isRate(vat.rate)) bad('vat.rate', 'must be a fraction between 0 and 1');
  vat.rate = rate4(vat.rate);
  if (!Array.isArray(vat.exempt_product_kinds) || vat.exempt_product_kinds.some((k: any) => !PRODUCT_KINDS.includes(k))) {
    bad('vat.exempt_product_kinds', `must list only ${PRODUCT_KINDS.join(', ')}`);
  }
  vat.exempt_product_kinds = [...new Set(vat.exempt_product_kinds as ProductKind[])];
  if (
    !Array.isArray(vat.exempt_category_ids) ||
    vat.exempt_category_ids.some((id: any) => !Number.isInteger(id) || id <= 0)
  ) {
    bad('vat.exempt_category_ids', 'must list category ids');
  }
  vat.exempt_category_ids = [...new Set(vat.exempt_category_ids as number[])].sort((a, b) => a - b);

  if (typeof sc.enabled !== 'boolean') bad('service_charge.enabled', 'must be true or false');
  if (!isRate(sc.rate)) bad('service_charge.rate', 'must be a fraction between 0 and 1');
  sc.rate = rate4(sc.rate);
  if (typeof sc.fixed !== 'number' || !Number.isFinite(sc.fixed) || sc.fixed < 0 || sc.fixed > 1_000_000) {
    bad('service_charge.fixed', 'must be between 0 and 1,000,000');
  }
  sc.fixed = Math.round(sc.fixed * 100) / 100;
  if (!isBearer(sc.bearer)) bad('service_charge.bearer', "must be 'vendor' or 'customer'");
  if (sc.enabled && sc.rate === 0 && sc.fixed === 0) bad('service_charge', 'set a rate or a fixed amount to turn it on');

  return {
    platform_fee: {
      default_rate: pf.default_rate,
      min_rate: pf.min_rate,
      max_rate: pf.max_rate,
      default_bearer: pf.default_bearer,
      vendor_can_choose: pf.vendor_can_choose,
    },
    vat: { rate: vat.rate, exempt_product_kinds: vat.exempt_product_kinds, exempt_category_ids: vat.exempt_category_ids },
    service_charge: { enabled: sc.enabled, rate: sc.rate, fixed: sc.fixed, bearer: sc.bearer },
  };
}

/** The settings in force: what staff saved, over the defaults. */
export async function loadFeeSettings(transaction?: Transaction): Promise<FeeSettings> {
  const row = await PlatformSettingModel.findOne({ where: { key: FEE_SETTINGS_KEY }, transaction });
  if (!row) return defaultFeeSettings();
  try {
    return normaliseFeeSettings(row.value);
  } catch {
    // A stored value that no longer validates (e.g. after a rule change)
    // must not stop checkout: fall back to the defaults, loudly.
    console.error('[fee-settings] stored settings are invalid; using defaults');
    return defaultFeeSettings();
  }
}

/** What kind a product is, for VAT. */
export function productKindOf(productType: string | null | undefined): ProductKind {
  if (productType === 'digital') return 'digital';
  if (productType === 'service') return 'service';
  return 'physical';
}

/** Whether a line carries VAT under the platform's rules. */
export function isTaxable(
  settings: FeeSettings,
  productType: string | null | undefined,
  vendorCategoryId: number | null | undefined,
): boolean {
  if (settings.vat.exempt_product_kinds.includes(productKindOf(productType))) return false;
  if (vendorCategoryId && settings.vat.exempt_category_ids.includes(vendorCategoryId)) return false;
  return true;
}

/** Who pays a vendor's platform fee: their choice if the platform lets them choose, else the default. */
export function platformFeeBearerFor(
  settings: FeeSettings,
  vendor: { platform_fee_bearer?: string | null },
): FeeBearer {
  const own = vendor.platform_fee_bearer;
  if (settings.platform_fee.vendor_can_choose && isBearer(own)) return own;
  return settings.platform_fee.default_bearer;
}

/** A vendor's commission: their own rate, else the platform default. */
export function commissionRateOf(settings: FeeSettings, vendor: { commission_rate?: string | number | null }): number {
  const own = vendor.commission_rate;
  if (own === null || own === undefined || own === '') return settings.platform_fee.default_rate;
  const r = Number(own);
  return isRate(r) ? r : settings.platform_fee.default_rate;
}

/** Staff: a vendor's own commission rate must sit within the platform range. */
export async function assertCommissionInRange(rate: number | null, transaction?: Transaction): Promise<void> {
  if (rate === null) return;
  const { platform_fee: pf } = await loadFeeSettings(transaction);
  if (rate < pf.min_rate || rate > pf.max_rate) {
    throw new BadRequestException(
      `Commission must be between ${(pf.min_rate * 100).toFixed(2)}% and ${(pf.max_rate * 100).toFixed(2)}% (platform settings)`,
    );
  }
}
