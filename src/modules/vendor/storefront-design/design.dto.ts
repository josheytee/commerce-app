import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsISO8601, IsObject, IsOptional } from 'class-validator';

/** A design as the editor sends it; checked in full by design-schema.ts (not here). */
export class DesignDraftDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'The design settings (see GET /storefront-design/catalogue)',
  })
  @IsObject()
  settings: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'draft_updated_at when the editor loaded the draft; a newer save is refused (409) instead of overwritten',
  })
  @IsOptional()
  @IsISO8601()
  base_updated_at?: string;
}

export class DesignPreviewDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  settings: Record<string, unknown>;
}
