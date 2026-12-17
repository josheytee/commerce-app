import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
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
