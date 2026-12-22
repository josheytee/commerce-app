import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { BookingStatusEnum } from 'src/shared';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class HoursRangeDto {
  @ApiProperty({ minimum: 0, maximum: 6, description: '0 = Sunday … 6 = Saturday' })
  @IsInt()
  @Min(0)
  @Max(6)
  weekday: number;

  @ApiProperty({ example: '09:00' })
  @Matches(TIME, { message: 'opens_at must be HH:MM' })
  opens_at: string;

  @ApiProperty({ example: '17:00' })
  @Matches(TIME, { message: 'closes_at must be HH:MM' })
  closes_at: string;
}

export class SetHoursDto {
  @ApiProperty({ type: [HoursRangeDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => HoursRangeDto)
  hours: HoursRangeDto[];
}

export class ClosureDto {
  @ApiProperty({ example: '2027-01-01' })
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date: string;

  @ApiPropertyOptional({ example: "New Year's Day" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

export class BookingSettingsDto {
  @ApiProperty({ example: 24, description: 'Free customer cancellation until this many hours before the booking' })
  @IsInt()
  @Min(0)
  @Max(720)
  cancel_cutoff_hours: number;
}

export class ServiceSettingsDto {
  @ApiProperty({ example: 45, description: 'Minutes one booking takes' })
  @IsInt()
  @Min(5)
  @Max(720)
  duration_minutes: number;

  @ApiProperty({ example: 2, description: 'Customers who can be booked into the same time' })
  @IsInt()
  @Min(1)
  @Max(100)
  capacity: number;
}

export class SlotsQueryDto {
  @ApiProperty({ example: '2027-01-15' })
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date: string;
}

export class BookingListQueryDto {
  @ApiPropertyOptional({ example: '2026-12-24', description: 'One day (Lagos time); default: today onwards' })
  @IsOptional()
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  @ApiPropertyOptional({ enum: ['confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'] })
  @IsOptional()
  @IsIn(['confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'])
  status?: BookingStatusEnum;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  store_id?: number;
}
