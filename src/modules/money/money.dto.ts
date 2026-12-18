import { PayoutStatus } from 'src/infrastructure';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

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

export class RequestPayoutDto {
  @ApiProperty({ example: 25000, description: 'NGN; at least PAYOUT_MINIMUM and at most the available balance' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(100_000_000)
  amount: number;
}

export class RejectPayoutDto {
  @ApiProperty({ example: 'Pending investigation of order #123' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class AdminPayoutQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: PayoutStatus, description: 'Default: requested (waiting for approval)' })
  @IsOptional()
  @IsIn(Object.values(PayoutStatus))
  status?: PayoutStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  vendor_id?: number;
}
