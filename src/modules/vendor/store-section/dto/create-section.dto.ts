import {
    ApiProperty,
    ApiPropertyOptional,
} from '@nestjs/swagger';
import { IsString, IsOptional, IsNumber } from 'class-validator';

export class CreateSectionDto {
    @ApiProperty({ example: 'Electronics' })
    @IsString()
    name: string;

    @ApiPropertyOptional({
        example: 'electronics',
        description: 'Made from the name when left out',
    })
    @IsString()
    @IsOptional()
    slug?: string;

    @ApiPropertyOptional({
        example: 'https://cdn.com/section-cover.jpg',
    })
    @IsString()
    @IsOptional()
    cover?: string;

    @ApiPropertyOptional({
        example: 'All electronic products',
    })
    @IsString()
    @IsOptional()
    description?: string;

    @ApiPropertyOptional({
        example: 1,
        description: 'Parent section ID (for nested sections)',
    })
    @IsNumber()
    @IsOptional()
    parent_id?: number;

    // No store_id: a section's store is the :storeId in the URL. A store_id
    // in the body is stripped by the global whitelist.
}
