import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { OrderStatusEnum } from 'src/shared';
import { commaList, SearchQueryDto } from 'src/shared/listing/listing-query';

export const FULFILLMENT_MODES = ['delivery', 'pickup', 'digital', 'appointment'] as const;

/** Filters shared by the order list and the order summary. */
export class VendorOrdersFilterDto extends SearchQueryDto {
  @ApiPropertyOptional({
    type: String,
    example: 'delivery,pickup',
    description: `Comma list of ${FULFILLMENT_MODES.join(', ')}`,
  })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(FULFILLMENT_MODES, { each: true })
  fulfillment_mode?: string[];
}

/** GET /vendors/:vendorId/orders */
export class VendorOrdersQueryDto extends VendorOrdersFilterDto {
  @ApiPropertyOptional({
    type: String,
    example: 'paid,confirmed,processing',
    description: 'Comma list of order statuses',
  })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(OrderStatusEnum), { each: true })
  status?: OrderStatusEnum[];

  @ApiPropertyOptional({ enum: ['created_at', 'total_amount'], default: 'created_at' })
  @IsOptional()
  @IsIn(['created_at', 'total_amount'])
  sort?: 'created_at' | 'total_amount';

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1, description: 'Page number (1-based)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20, minimum: 1, maximum: 100, description: 'Items per page' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
