import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  InventoryMovementTypeEnum,
  StockAdjustmentReasonEnum,
  StockAdjustmentTypeEnum,
} from 'src/shared';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Query strings: only the literal 'true' is true (Boolean('false') is true). */
const strictTrue = ({ value }: { value: unknown }) =>
  value === true || value === 'true';

export class InventorySummaryQueryDto {
  @ApiPropertyOptional({
    description: "Only this store (must be the vendor's)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;
}

export class InventoryListQueryDto extends InventorySummaryQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    description: 'Product name, SKU, variant name, or exact product id',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    enum: ['in_stock', 'low_stock', 'out_of_stock', 'reserved'],
  })
  @IsOptional()
  @IsIn(['in_stock', 'low_stock', 'out_of_stock', 'reserved'])
  stock_status?: 'in_stock' | 'low_stock' | 'out_of_stock' | 'reserved';

  @ApiPropertyOptional({
    description: 'Product section (the category products are grouped in)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  section_id?: number;

  @ApiPropertyOptional({ enum: ['physical', 'digital'], default: 'physical' })
  @IsOptional()
  @IsIn(['physical', 'digital'])
  product_type?: 'physical' | 'digital' = 'physical';

  @ApiPropertyOptional({ description: 'Stock on hand at least' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  min_stock?: number;

  @ApiPropertyOptional({ description: 'Stock on hand at most' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  max_stock?: number;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Last updated on or after (Lagos day)',
  })
  @IsOptional()
  @Matches(DAY, { message: 'updated_from must be YYYY-MM-DD' })
  updated_from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Last updated on or before (Lagos day)',
  })
  @IsOptional()
  @Matches(DAY, { message: 'updated_to must be YYYY-MM-DD' })
  updated_to?: string;

  @ApiPropertyOptional({
    description: 'Only variants with no low-stock threshold',
  })
  @IsOptional()
  @Transform(strictTrue)
  no_threshold?: boolean;

  @ApiPropertyOptional({
    enum: ['updated_at', 'product_name', 'available', 'stock_on_hand'],
    default: 'updated_at',
  })
  @IsOptional()
  @IsIn(['updated_at', 'product_name', 'available', 'stock_on_hand'])
  sort?: 'updated_at' | 'product_name' | 'available' | 'stock_on_hand';

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}

export class InventoryMovementQueryDto extends InventorySummaryQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  variant_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional({
    description: `Comma-separated: ${Object.values(InventoryMovementTypeEnum).join(', ')}`,
    example: 'sale,manual_deduction',
  })
  @IsOptional()
  @IsString()
  @Matches(
    new RegExp(
      `^(${Object.values(InventoryMovementTypeEnum).join('|')})(,(${Object.values(InventoryMovementTypeEnum).join('|')}))*$`,
    ),
    {
      message: `movement_type must be a comma-separated list of: ${Object.values(InventoryMovementTypeEnum).join(', ')}`,
    },
  )
  movement_type?: string;

  @ApiPropertyOptional({ description: 'Product name, SKU or variant name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class StockAdjustmentDto {
  @ApiProperty({ enum: StockAdjustmentTypeEnum })
  @IsEnum(StockAdjustmentTypeEnum)
  type: StockAdjustmentTypeEnum;

  @ApiProperty({
    description: 'Units to add or remove; for "set", the new stock on hand',
    minimum: 0,
    maximum: 1_000_000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  quantity: number;

  @ApiProperty({
    enum: StockAdjustmentReasonEnum,
    description:
      'new_stock and returned only increase; damaged and lost only decrease; correction and other either way',
  })
  @IsEnum(StockAdjustmentReasonEnum)
  reason: StockAdjustmentReasonEnum;

  @ApiPropertyOptional({
    maxLength: 500,
    description: 'Required when reason is "other"',
  })
  @ValidateIf(
    (o) => o.reason === StockAdjustmentReasonEnum.OTHER || o.note !== undefined,
  )
  @IsString()
  @MaxLength(500)
  @Matches(/\S/, { message: 'note is required when the reason is "other"' })
  note?: string;

  @ApiPropertyOptional({
    description: 'Stock on hand the vendor saw; 409 if it has changed since',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_stock_on_hand?: number;

  @ApiPropertyOptional({
    description:
      'Only with reason "returned": the order the item came back from',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  order_id?: number;
}

export class StockThresholdDto {
  @ApiProperty({
    nullable: true,
    minimum: 0,
    maximum: 100000,
    description: 'null clears it',
  })
  @ValidateIf((o) => o.low_stock_threshold !== null)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  low_stock_threshold: number | null;
}

// ---------- Response shapes (Swagger) ----------

class IdName {
  @ApiProperty() id: number;
  @ApiProperty() name: string;
}

export class InventorySummaryDto {
  @ApiProperty({
    description: 'Physical products with at least one live variant',
  })
  products: number;
  @ApiProperty({ description: 'Physical variants counted below' })
  variants: number;
  @ApiProperty({ description: 'Units held' }) stock_on_hand: number;
  @ApiProperty({ description: 'Units held by carts and unpaid checkouts' })
  reserved: number;
  @ApiProperty({
    description: 'Units free to sell: sum of max(stock - reserved, 0)',
  })
  available: number;
  @ApiProperty({ description: 'Variants with 0 < available <= threshold' })
  low_stock: number;
  @ApiProperty({ description: 'Variants with nothing available' })
  out_of_stock: number;
  @ApiProperty({ description: 'Variants with no threshold set' })
  no_threshold: number;
}

export class InventoryRowDto {
  @ApiProperty({ nullable: true }) inventory_id: number | null;
  @ApiProperty() variant_id: number;
  @ApiProperty() product_id: number;
  @ApiProperty() product_name: string;
  @ApiProperty({ nullable: true }) product_image: string | null;
  @ApiProperty({ enum: ['physical', 'digital'] }) product_type: string;
  @ApiProperty({ nullable: true }) variant_name: string | null;
  @ApiProperty() is_default_variant: boolean;
  @ApiProperty() variant_count: number;
  @ApiProperty({
    nullable: true,
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  attributes: Record<string, string> | null;
  @ApiProperty({ nullable: true }) sku: string | null;
  @ApiProperty({ nullable: true, type: IdName }) section: IdName | null;
  @ApiProperty({ type: IdName }) store: IdName;
  @ApiProperty({ nullable: true, description: 'null for digital (unlimited)' })
  stock_on_hand: number | null;
  @ApiProperty({ nullable: true }) reserved: number | null;
  @ApiProperty({ nullable: true }) available: number | null;
  @ApiProperty({ nullable: true, description: 'null = not configured' })
  low_stock_threshold: number | null;
  @ApiProperty({
    enum: ['in_stock', 'low_stock', 'out_of_stock', 'not_tracked'],
  })
  stock_status: string;
  @ApiProperty() allow_backorders: boolean;
  @ApiProperty() updated_at: string;
}

class MovementActorDto {
  @ApiProperty({
    enum: ['vendor_user', 'customer', 'system', 'platform_admin'],
  })
  type: string;
  @ApiProperty({ nullable: true }) id: number | null;
  @ApiProperty({ nullable: true }) name: string | null;
}

export class InventoryMovementDto {
  @ApiProperty() id: number;
  @ApiProperty() variant_id: number;
  @ApiProperty() product_id: number;
  @ApiProperty() product_name: string;
  @ApiProperty({ nullable: true }) variant_name: string | null;
  @ApiProperty({ nullable: true }) sku: string | null;
  @ApiProperty({ enum: InventoryMovementTypeEnum }) movement_type: string;
  @ApiProperty() stock_before: number;
  @ApiProperty() stock_change: number;
  @ApiProperty() stock_after: number;
  @ApiProperty() reserved_before: number;
  @ApiProperty() reserved_change: number;
  @ApiProperty() reserved_after: number;
  @ApiProperty({ nullable: true }) reason: string | null;
  @ApiProperty({ nullable: true }) note: string | null;
  @ApiProperty({ nullable: true }) order_id: number | null;
  @ApiProperty({ nullable: true }) order_reference: string | null;
  @ApiProperty({ type: MovementActorDto }) actor: MovementActorDto;
  @ApiProperty() created_at: string;
}

export class StockAdjustmentResultDto {
  @ApiProperty({ type: InventoryRowDto }) item: InventoryRowDto;
  @ApiProperty({ type: InventoryMovementDto }) movement: InventoryMovementDto;
}
