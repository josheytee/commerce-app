import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
/** '' clears an optional text field. */
const blankToNull = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || null : value;

export class CreateSectionDto {
  @ApiProperty({ example: 'New Arrivals' })
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Give the section a name' })
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    example: 'new-arrivals',
    description:
      'Lower-case letters, numbers and hyphens; made from the name when left out. Unique within the store.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: 'Use lower-case letters, numbers and single hyphens only',
  })
  slug?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.com/section-cover.jpg',
    nullable: true,
  })
  @Transform(blankToNull)
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(500)
  cover?: string | null;

  @ApiPropertyOptional({ example: 'Just in this week', nullable: true })
  @Transform(blankToNull)
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    example: 1,
    description: 'Parent section ID (for nested sections)',
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  parent_id?: number | null;

  @ApiPropertyOptional({
    description: 'Shown to customers. Off = archived.',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  is_active?: boolean;

  @ApiPropertyOptional({
    description: 'Label on product cards',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  show_on_cards?: boolean;

  @ApiPropertyOptional({
    description: 'A block on the vendor page, and its own page',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  show_on_storefront?: boolean;

  @ApiPropertyOptional({
    description: 'Search and sharing title',
    nullable: true,
  })
  @Transform(blankToNull)
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(160)
  meta_title?: string | null;

  @ApiPropertyOptional({
    description: 'Search and sharing description',
    nullable: true,
  })
  @Transform(blankToNull)
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  meta_description?: string | null;

  // No store_id or sort_order: a section's store is the :storeId in the URL
  // (a store_id in the body is stripped by the global whitelist), and order
  // is set with PUT …/sections/order.
}
