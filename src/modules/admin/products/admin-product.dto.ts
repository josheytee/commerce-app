import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { PRODUCT_REPORT_REASONS } from 'src/infrastructure/database/models/product-report.model';
import { commaList } from 'src/shared/listing/listing-query';
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const PRODUCT_VIEWS = [
  'reported',
  'review_requested',
  'removed',
  'all',
] as const;
export type ProductView = (typeof PRODUCT_VIEWS)[number];

/** Filters shared by the product review list and its summary. */
export class AdminProductFilterDto {
  @ApiPropertyOptional({ description: 'Product name or web address' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  vendor_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  store_id?: number;
}

export class AdminProductQueryDto extends AdminProductFilterDto {
  @ApiPropertyOptional({
    enum: PRODUCT_VIEWS,
    description:
      'reported: open reports (most reported first); review_requested: taken down, vendor asked for another look; removed: taken down; all: every product. Default reported.',
  })
  @IsOptional()
  @IsIn(PRODUCT_VIEWS as unknown as string[])
  view?: ProductView;

  @ApiPropertyOptional({ type: String, example: 'counterfeit,scam', description: `Products with an open report for any of: ${PRODUCT_REPORT_REASONS.join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(PRODUCT_REPORT_REASONS as unknown as string[], { each: true })
  reason?: string[];

  @ApiPropertyOptional({ enum: ['physical', 'digital', 'service'], description: 'physical = simple, variable and bundle' })
  @IsOptional()
  @IsIn(['physical', 'digital', 'service'])
  type_group?: 'physical' | 'digital' | 'service';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ProductNoteDto {
  @ApiPropertyOptional({ description: 'Optional note kept in the audit log' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ProductReasonDto {
  @ApiProperty({
    description: 'Why; the vendor sees it and it is kept in the audit log',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;
}
