import { LedgerEntryType, PayoutStatus } from 'src/infrastructure';
import { commaList, DAY } from 'src/shared/listing/listing-query';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class PageQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class LedgerAdjustmentDto {
  @ApiProperty({ example: -1500, description: 'Signed amount in NGN: positive credits the vendor, negative debits' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-100_000_000)
  @Max(100_000_000)
  amount: number;

  @ApiProperty({ example: 'Courier damage compensation' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  description: string;
}

export class SetPayoutAccountDto {
  @ApiProperty({ example: '058', description: 'Bank code from GET /payout-banks' })
  @IsString()
  @Matches(/^[0-9A-Za-z]{2,20}$/)
  bank_code: string;

  @ApiProperty({ example: '0123456789', description: 'NUBAN (10 digits)' })
  @IsString()
  @Matches(/^\d{10}$/, { message: 'account_number must be 10 digits' })
  account_number: string;
}

export class RequestPayoutDto {
  @ApiProperty({ example: 25000, description: 'NGN; at least PAYOUT_MINIMUM and at most the available balance' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount: number;
}

export class RejectPayoutDto {
  @ApiProperty({ example: 'Pending investigation of order #123' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

/** Filters shared by the staff payout list and its summary. */
export class AdminPayoutFilterDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Requested on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Requested on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class AdminPayoutQueryDto extends AdminPayoutFilterDto {
  @ApiPropertyOptional({ type: String, example: 'requested', description: `Comma list of ${Object.values(PayoutStatus).join(', ')}. Default: requested (waiting for approval)` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(PayoutStatus), { each: true })
  status?: PayoutStatus[];

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** GET vendors/:id/ledger */
export class LedgerQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ type: String, example: 'sale,refund', description: `Comma list of ${Object.values(LedgerEntryType).join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(LedgerEntryType), { each: true })
  type?: LedgerEntryType[];

  @ApiPropertyOptional({ enum: ['available', 'pending'], description: 'available: payable now; pending: still on hold' })
  @IsOptional()
  @IsIn(['available', 'pending'])
  state?: 'available' | 'pending';

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Recorded on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Recorded on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

/** GET vendors/:id/payouts */
export class VendorPayoutQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ type: String, example: 'requested,processing', description: `Comma list of ${Object.values(PayoutStatus).join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(PayoutStatus), { each: true })
  status?: PayoutStatus[];

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Requested on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Requested on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

/** GET vendors/:id/earnings/summary */
export class EarningsSummaryQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'From this Lagos day (inclusive); default: all time' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'To this Lagos day (inclusive)' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({ description: "Only sales and refunds of this store's orders (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;
}

/**
 * Staff: change platform fee, VAT and service charge settings. Send any
 * part; the rest is kept. Each part is checked as a whole (400 names the
 * field). Applies to orders placed from now on.
 */
export class UpdateFeeSettingsDto {
  @ApiPropertyOptional({
    description: 'default_rate, min_rate, max_rate (fractions 0–1), default_bearer (vendor | customer), vendor_can_choose',
    example: { default_rate: 0.1, min_rate: 0.05, max_rate: 0.2, default_bearer: 'vendor', vendor_can_choose: true },
  })
  @IsOptional()
  @IsObject()
  platform_fee?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'rate (fraction), exempt_product_kinds (physical | digital | service), exempt_category_ids (vendor business categories)',
    example: { rate: 0.075, exempt_product_kinds: [], exempt_category_ids: [] },
  })
  @IsOptional()
  @IsObject()
  vat?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'enabled, rate (fraction of the subtotal), fixed (naira per order), bearer (vendor | customer)',
    example: { enabled: false, rate: 0, fixed: 0, bearer: 'customer' },
  })
  @IsOptional()
  @IsObject()
  service_charge?: Record<string, unknown>;
}

/** Owner: who pays the platform fee on future orders. */
export class SetFeeBearerDto {
  @ApiProperty({ enum: ['vendor', 'customer'], nullable: true, description: 'null: follow the platform default' })
  @IsOptional()
  @IsIn(['vendor', 'customer', null])
  platform_fee_bearer: 'vendor' | 'customer' | null;
}
