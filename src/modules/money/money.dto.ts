import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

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

export class SetPayoutAccountDto {
  @ApiProperty({ example: '058', description: 'Bank code from GET /payout-banks' })
  @IsString()
  @Matches(/^[0-9A-Za-z]{2,20}$/)
  bank_code: string;

  @ApiProperty({ example: '0123456789', description: 'NUBAN (10 digits)' })
  @IsString()
  @Matches(/^\d{10}$/, { message: 'account_number must be 10 digits' })
  account_number: string;
}
