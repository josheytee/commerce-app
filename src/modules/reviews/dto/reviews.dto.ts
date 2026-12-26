import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { REVIEW_SORTS, ReviewSort } from '../review-rules';

/** No control characters other than tab and newlines. */
const PLAIN_TEXT = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]*$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const REVIEW_TITLE_MAX = 120;
export const REVIEW_TEXT_MAX = 2000;

export class CreateReviewDto {
  @ApiProperty({
    minimum: 1,
    maximum: 5,
    example: 5,
    description: 'Whole stars, 1 to 5',
  })
  @Type(() => Number)
  @IsInt({ message: 'Choose 1 to 5 stars' })
  @Min(1, { message: 'Choose 1 to 5 stars' })
  @Max(5, { message: 'Choose 1 to 5 stars' })
  rating: number;

  @ApiPropertyOptional({
    maxLength: REVIEW_TITLE_MAX,
    example: 'Great quality',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REVIEW_TITLE_MAX)
  @Matches(PLAIN_TEXT, {
    message: 'title contains characters that are not allowed',
  })
  title?: string;

  @ApiPropertyOptional({
    maxLength: REVIEW_TEXT_MAX,
    example: 'Fits perfectly and arrived quickly.',
    description: 'Optional: a rating alone is a review. Plain text.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REVIEW_TEXT_MAX)
  @Matches(PLAIN_TEXT, {
    message: 'content contains characters that are not allowed',
  })
  content?: string;
}

/** Edit your own review: any of rating, title, text ('' clears the text). */
export class UpdateReviewDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Choose 1 to 5 stars' })
  @Min(1, { message: 'Choose 1 to 5 stars' })
  @Max(5, { message: 'Choose 1 to 5 stars' })
  rating?: number;

  @ApiPropertyOptional({ maxLength: REVIEW_TITLE_MAX })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REVIEW_TITLE_MAX)
  @Matches(PLAIN_TEXT, {
    message: 'title contains characters that are not allowed',
  })
  title?: string;

  @ApiPropertyOptional({ maxLength: REVIEW_TEXT_MAX })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(REVIEW_TEXT_MAX)
  @Matches(PLAIN_TEXT, {
    message: 'content contains characters that are not allowed',
  })
  content?: string;
}

export class ReviewPageDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 10, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 10;

  @ApiPropertyOptional({ enum: REVIEW_SORTS, default: 'newest' })
  @IsOptional()
  @IsIn(REVIEW_SORTS as unknown as string[])
  sort?: ReviewSort = 'newest';
}

/** Public lists: one product's or one business's published reviews. */
export class PublicReviewQueryDto extends ReviewPageDto {
  @ApiPropertyOptional({ description: 'Reviews of this product' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional({
    description: "Reviews of all this business's products",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 5,
    description: 'Only reviews with this many stars',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}

export class PublicReviewSummaryQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;
}

/** A business's reviews in Shop Admin (published only, read-only). */
export class VendorReviewQueryDto extends ReviewPageDto {
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional({
    description: "Only this store's products (must be the vendor's)",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ description: 'Review text, title or product name' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;
}

export const STAFF_REVIEW_STATUSES = [
  'published',
  'hidden',
  'removed',
] as const;

export class StaffReviewFilterDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  product_id?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({ description: 'From this day (Lagos), YYYY-MM-DD' })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({
    description: 'Up to and including this day (Lagos), YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(DAY)
  to?: string;

  @ApiPropertyOptional({
    description:
      'Review text, product, business or customer name, or review id',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class StaffReviewQueryDto extends StaffReviewFilterDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: STAFF_REVIEW_STATUSES })
  @IsOptional()
  @IsIn(STAFF_REVIEW_STATUSES as unknown as string[])
  status?: (typeof STAFF_REVIEW_STATUSES)[number];

  @ApiPropertyOptional({ enum: REVIEW_SORTS, default: 'newest' })
  @IsOptional()
  @IsIn(REVIEW_SORTS as unknown as string[])
  sort?: ReviewSort = 'newest';
}

export class ModerationReasonDto {
  @ApiProperty({
    minLength: 3,
    maxLength: 1000,
    description: 'Why (kept in the audit trail)',
  })
  @Transform(trim)
  @IsString()
  @MinLength(3, { message: 'Say why (at least 3 characters)' })
  @MaxLength(1000)
  reason: string;
}

export class OptionalReasonDto {
  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
