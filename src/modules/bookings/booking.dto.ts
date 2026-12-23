import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { commaList } from 'src/shared/listing/listing-query';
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

export const BOOKING_LIST_STATUSES = ['confirmed', 'in_progress', 'completed', 'cancelled', 'no_show'] as const;

/** Filters shared by the bookings list and its summary. */
export class BookingFilterQueryDto {
  @ApiPropertyOptional({ example: '2026-12-24', description: 'One day (Lagos time); the same as from=to=date' })
  @IsOptional()
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Booked for this day or later. With no date, from or to: today onwards' })
  @IsOptional()
  @Matches(DATE, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'Booked for this day or earlier' })
  @IsOptional()
  @Matches(DATE, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({ description: "Only this store (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;

  @ApiPropertyOptional({ description: 'Only bookings of this service (product id)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional({ description: 'Customer name, email or phone, order reference, or service name contains this' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class BookingListQueryDto extends BookingFilterQueryDto {
  @ApiPropertyOptional({ type: String, example: 'confirmed,in_progress', description: `Comma list of ${BOOKING_LIST_STATUSES.join(', ')}; default: all but held` })
  @IsOptional()
  @Transform(commaList)
  @IsArray()
  @IsIn(BOOKING_LIST_STATUSES, { each: true })
  status?: BookingStatusEnum[];

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'asc', description: 'By booking date and start time' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
