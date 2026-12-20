import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { VendorStatusEnum } from 'src/shared';

export const VENDOR_LIST_STATUSES = [...Object.values(VendorStatusEnum), 'all'] as const;

export class AdminVendorQueryDto {
  @ApiPropertyOptional({ enum: VENDOR_LIST_STATUSES, description: 'Default: pending. all: every status' })
  @IsOptional()
  @IsIn(VENDOR_LIST_STATUSES as unknown as string[])
  status?: VendorStatusEnum | 'all';

  @ApiPropertyOptional({ description: 'Business name, email or web address' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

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

export class VendorDecisionDto {
  @ApiPropertyOptional({ description: 'Optional note kept in the audit log' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class VendorReasonDto {
  @ApiProperty({ description: 'Why; kept in the audit log' })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;
}

export class VendorCommissionDto {
  @ApiProperty({ nullable: true, example: 0.08, description: 'Commission rate 0–1 (0.08 = 8%); null for the platform default' })
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(1)
  rate: number | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class DocumentReasonDto {
  @ApiProperty({ description: 'What is wrong with it; the vendor sees this' })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason: string;
}
