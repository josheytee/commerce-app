import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class PageQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class LedgerAdjustmentDto {
  @ApiProperty({ example: -1500, description: 'Signed amount in NGN: positive credits the vendor, negative debits' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-100_000_000)
  @Max(100_000_000)
  amount: number;

  @ApiProperty({ example: 'Courier damage compensation' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  description: string;
}
