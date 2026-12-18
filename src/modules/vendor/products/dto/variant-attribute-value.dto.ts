// src/modules/vendor/products/dto/variant-attribute-value.dto.ts
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

export class VariantAttributeValueDto {
    @ApiProperty({ example: 1, description: 'Attribute id (platform or vendor)' })
    @IsInt()
    attribute_id: number;

    @ApiPropertyOptional({ example: 5, description: 'An existing value of the attribute. Send this or attribute_value.' })
    @ValidateIf((o) => o.attribute_value === undefined || o.attribute_value === null || o.attribute_value_id != null)
    @IsInt({ message: 'attribute_value_id or attribute_value is required' })
    attribute_value_id?: number | null;

    @ApiPropertyOptional({ example: 'Navy', description: 'A new value, created if missing. Send this or attribute_value_id.' })
    @IsOptional()
    @IsString()
    @MaxLength(100)
    attribute_value?: string | null;
}