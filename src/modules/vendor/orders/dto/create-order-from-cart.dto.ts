import { AttributionDto } from './attribution.dto';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsPositive, IsString, IsUUID, MaxLength } from 'class-validator';

export class CreateOrderFromCartDto {
    // @ApiProperty({
    //     description: 'The ID of the customer placing the order',
    //     example: 123,
    // })
    // customer_id: number;

    @ApiPropertyOptional({ example: 'Leave at the front desk' })
    @IsOptional()
    @IsString()
    @MaxLength(500)
    notes?: string;

    @ApiProperty({
        example: '550e8400-e29b-41d4-a716-446655440000',
        description: 'Client-generated UUID. Retries with the same key return the same checkout.',
    })
    @IsUUID()
    idempotency_key: string;

    @ApiPropertyOptional({
        description: 'The delivery address. Required unless the cart holds only service bookings.',
        example: 456,
    })
    @IsOptional()
    @IsInt()
    @IsPositive()
    shipping_address_id?: number;

    @ApiPropertyOptional({ type: () => AttributionDto, description: 'UTM tags from the link the shopper arrived by' })
    @IsOptional()
    @ValidateNested()
    @Type(() => AttributionDto)
    attribution?: AttributionDto;
}
