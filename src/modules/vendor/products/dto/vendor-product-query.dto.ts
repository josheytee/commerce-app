import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { BasePaginationQueryDto } from 'src/shared/dto/common/pagination.dto';
import { ProductStatusEnum, ProductTypeEnum } from 'src/shared/enums/product.enum';

/** GET /vendors/:vendorId/products: one page of the vendor's products, newest first. */
export class VendorProductQueryDto extends BasePaginationQueryDto {
  @ApiPropertyOptional({ enum: ProductStatusEnum })
  @IsOptional()
  @IsEnum(ProductStatusEnum)
  status?: ProductStatusEnum;

  @ApiPropertyOptional({ enum: ProductTypeEnum })
  @IsOptional()
  @IsEnum(ProductTypeEnum)
  product_type?: ProductTypeEnum;

  @ApiPropertyOptional({ description: 'Only products of this store' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;

  @ApiPropertyOptional({ description: 'Product name or variant SKU contains this text' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}
