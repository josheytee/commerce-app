import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { StoreStatusEnum } from 'src/shared';

export class AdminStoreQueryDto {
  @ApiPropertyOptional({ enum: StoreStatusEnum })
  @IsOptional()
  @IsEnum(StoreStatusEnum)
  status?: StoreStatusEnum;

  @ApiPropertyOptional({
    description: 'true: verified only; false: not verified',
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  verified?: boolean;

  @ApiPropertyOptional({ description: 'Store, business or web address' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  vendor_id?: number;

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
