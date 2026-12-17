import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { VendorStatusEnum } from 'src/shared';

export class AdminVendorQueryDto {
  @ApiPropertyOptional({ enum: VendorStatusEnum, description: 'Default: pending' })
  @IsOptional()
  @IsEnum(VendorStatusEnum)
  status?: VendorStatusEnum;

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
