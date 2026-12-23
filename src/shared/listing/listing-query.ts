import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { StoreModel } from 'src/infrastructure';

/**
 * Shared pieces for vendor list and summary endpoints: comma lists, strict
 * booleans, Lagos-day date ranges, escaped search and the store check.
 */

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const TZ = 'Africa/Lagos';

/** `a,b,c` (or a repeated param) as a trimmed, de-duplicated array. */
export const commaList = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null || value === '') return undefined;
  const parts = (Array.isArray(value) ? value : [value])
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
  return parts.length ? [...new Set(parts)] : undefined;
};

/** Query strings: only `true` and `false` mean anything (Boolean('false') is true). */
export const strictBool = ({ value }: { value: unknown }): unknown => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

/** ILIKE '%…%' with the user's %, _ and \ taken literally. */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Start of a Lagos day / start of the day after, for `col >= start AND col < end`. */
export const lagosDayStart = (param: string) => `((:${param})::date::timestamp AT TIME ZONE '${TZ}')`;
export const lagosDayEnd = (param: string) => `(((:${param})::date + 1)::timestamp AT TIME ZONE '${TZ}')`;

/** Lagos is UTC+1 all year (no daylight saving): instants for ORM where clauses. */
export const lagosDayStartDate = (day: string) => new Date(`${day}T00:00:00+01:00`);
export const lagosDayEndDate = (day: string) => new Date(lagosDayStartDate(day).getTime() + 86_400_000);

/** Today's date in Lagos, YYYY-MM-DD. */
export function lagosToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(now);
}

export class DateRangeQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'From this Lagos day (inclusive), YYYY-MM-DD' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31', description: 'To this Lagos day (inclusive), YYYY-MM-DD' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be YYYY-MM-DD' })
  to?: string;
}

export class StoreFilterQueryDto extends DateRangeQueryDto {
  @ApiPropertyOptional({ description: "Only this store (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;
}

export class SearchQueryDto extends StoreFilterQueryDto {
  @ApiPropertyOptional({ description: 'Contains this text (case-insensitive)' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

/** 400 when the range is backwards or a day does not exist (2026-02-30). */
export function assertRange(q: { from?: string; to?: string }): void {
  for (const d of [q.from, q.to]) {
    if (!d) continue;
    const parsed = new Date(`${d}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== d) {
      throw new BadRequestException(`${d} is not a date`);
    }
  }
  if (q.from && q.to && q.from > q.to) throw new BadRequestException('from must not be after to');
}

/** 404 unless the store is the vendor's: a filter never reaches another vendor's data. */
export async function assertVendorStore(vendorId: number, storeId?: number): Promise<void> {
  if (storeId === undefined) return;
  const store = await StoreModel.findOne({ where: { id: storeId, vendor_id: vendorId }, attributes: ['id'] });
  if (!store) throw new NotFoundException('Store not found');
}

/**
 * Adds `col >= from-day AND col < day-after-to` to a raw-SQL where list.
 * Replacement names are prefixed so several ranges can share one query.
 */
export function pushRange(
  where: string[],
  r: Record<string, unknown>,
  col: string,
  q: { from?: string; to?: string },
  prefix = 'range',
): void {
  if (q.from) {
    where.push(`${col} >= ${lagosDayStart(`${prefix}From`)}`);
    r[`${prefix}From`] = q.from;
  }
  if (q.to) {
    where.push(`${col} < ${lagosDayEnd(`${prefix}To`)}`);
    r[`${prefix}To`] = q.to;
  }
}
