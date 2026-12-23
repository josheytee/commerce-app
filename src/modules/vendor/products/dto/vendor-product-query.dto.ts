import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { BasePaginationQueryDto } from 'src/shared/dto/common/pagination.dto';
import { ProductStatusEnum, ProductTypeEnum } from 'src/shared/enums/product.enum';
import { commaList, strictBool } from 'src/shared/listing/listing-query';

/** Product types by how they are sold: stocked goods, downloads, bookings. */
export const PRODUCT_TYPE_GROUPS: Record<'physical' | 'digital' | 'service', ProductTypeEnum[]> = {
  physical: [ProductTypeEnum.SIMPLE, ProductTypeEnum.VARIABLE, ProductTypeEnum.BUNDLE],
  digital: [ProductTypeEnum.DIGITAL],
  service: [ProductTypeEnum.SERVICE],
};

export class VendorProductSummaryQueryDto {
  @ApiPropertyOptional({ description: "Only products of this store (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;
}

/** GET /vendors/:vendorId/products: one page of the vendor's products, newest first. */
export class VendorProductQueryDto extends BasePaginationQueryDto {
  @ApiPropertyOptional({ type: String, example: 'draft,published', description: `Comma list of ${Object.values(ProductStatusEnum).join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(ProductStatusEnum), { each: true })
  status?: ProductStatusEnum[];

  @ApiPropertyOptional({ enum: ProductTypeEnum })
  @IsOptional()
  @IsEnum(ProductTypeEnum)
  product_type?: ProductTypeEnum;

  @ApiPropertyOptional({ enum: ['physical', 'digital', 'service'], description: 'physical = simple, variable and bundle' })
  @IsOptional()
  @IsIn(['physical', 'digital', 'service'])
  type_group?: 'physical' | 'digital' | 'service';

  @ApiPropertyOptional({ description: "Only products of this store (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;

  @ApiPropertyOptional({ description: 'Only products in this section' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  section_id?: number;

  @ApiPropertyOptional({ description: 'true: shown in the shop; false: hidden by the vendor' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({ description: 'true: taken down by Ojalanta; false: not taken down' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  removed?: boolean;

  @ApiPropertyOptional({ description: 'true: the vendor asked for a review of a take-down; false: no review asked' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  review_requested?: boolean;

  @ApiPropertyOptional({ description: 'Product name or variant SKU contains this text' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
