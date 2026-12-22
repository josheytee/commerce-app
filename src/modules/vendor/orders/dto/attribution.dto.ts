import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';

// Campaign tags as people write them: letters, digits and - _ . + space %
const UTM = /^[\w.\-+ %]{1,100}$/;

/** Where the shopper came from (UTM tags on the link they opened), kept on the checkout. */
export class AttributionDto {
  @ApiPropertyOptional({ example: 'instagram' })
  @IsOptional()
  @IsString()
  @Matches(UTM)
  utm_source?: string;

  @ApiPropertyOptional({ example: 'social' })
  @IsOptional()
  @IsString()
  @Matches(UTM)
  utm_medium?: string;

  @ApiPropertyOptional({ example: 'december-sale' })
  @IsOptional()
  @IsString()
  @Matches(UTM)
  utm_campaign?: string;
}

/** The checkout metadata fields for it (only tags that were sent). */
export function attributionMetadata(
  a?: AttributionDto | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign'] as const)
    if (a?.[key]) out[key] = a[key]!;
  return out;
}
