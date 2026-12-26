import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class PublicSectionsQueryDto {
  @ApiPropertyOptional({ description: 'One store: its id or slug' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  store?: string;

  @ApiPropertyOptional({
    description: 'Products to include with each section',
    default: 8,
    maximum: 12,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  preview?: number = 8;

  @ApiPropertyOptional({
    description: 'Most sections to return',
    default: 12,
    maximum: 24,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(24)
  limit?: number = 12;
}

export class PublicSectionQueryDto {
  @ApiPropertyOptional({
    description:
      'The store, when two of the business’s stores use the same section link: its id or slug',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  store?: string;
}

export const SECTION_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export class SectionSlugParam {
  @IsString()
  @Matches(SECTION_SLUG)
  @MaxLength(100)
  slug: string;
}
