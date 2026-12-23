import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  Matches,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { StoreStatusEnum } from 'src/shared';
import { commaList, DAY, strictBool } from 'src/shared/listing/listing-query';

/** Filters shared by the store list and its summary. */
export class AdminStoreFilterDto {
  @ApiPropertyOptional({ description: 'Store, business or web address' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ description: "Only this business's stores" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Opened on this Lagos day or later' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Opened on this Lagos day or earlier' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class AdminStoreQueryDto extends AdminStoreFilterDto {
  @ApiPropertyOptional({ type: String, example: 'active', description: `Comma list of ${Object.values(StoreStatusEnum).join(', ')}` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(Object.values(StoreStatusEnum), { each: true })
  status?: StoreStatusEnum[];

  @ApiPropertyOptional({ description: 'true: verified only; false: not verified' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  verified?: boolean;

  @ApiPropertyOptional({ description: 'true: has products with open reports' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  open_reports?: boolean;

  @ApiPropertyOptional({ description: 'true: no product is live (published, shown and not taken down)' })
  @IsOptional()
  @Transform(strictBool)
  @IsBoolean()
  no_live_products?: boolean;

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

export class StoreNoteDto {
  @ApiPropertyOptional({ description: 'Optional note kept in the audit log' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class StoreReasonDto {
  @ApiProperty({
    description: 'Why; the vendor sees it and it is kept in the audit log',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;
}
