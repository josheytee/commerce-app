import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsPositive } from 'class-validator';

export class CheckoutQuoteDto {
    @ApiPropertyOptional({
        description: 'The delivery address. Required unless the cart holds only service bookings.',
        example: 456,
    })
    @IsOptional()
    @IsInt()
    @IsPositive()
    shipping_address_id?: number;
}
