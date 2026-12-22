import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsUUID,
  ValidateNested,
  ArrayMinSize,
  IsOptional,
  IsInt,
  IsPositive,
  Min,
  Matches,
  IsString,
  MaxLength,
} from 'class-validator';
import { CartItemDto } from './cart-item.dto';
export class CreateCartDto {
  @ApiProperty({
    description: 'The ID of the customer',
    example: 123,
    type: Number,
  })
  @IsInt()
  @IsPositive()
  customer_id?: number;

  @ApiProperty({
    description: 'Array of cart items',
    type: [CartItemDto],
    example: [
      {
        product_variant_id: 123,
        store_id: 45,
        quantity: 2,
      },
      {
        product_variant_id: 456,
        store_id: 45,
        quantity: 1,
      },
    ],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CartItemDto)
  @ArrayMinSize(1, { message: 'Cart must have at least one item' })
  items: CartItemDto[];
}

export class AddToCartDto {
  @ApiProperty({
    description: 'Product ID',
    example: 123,
  })
  @IsInt()
  @IsPositive()
  product_id: number;

  @ApiPropertyOptional({
    description: 'Product variant ID (optional for simple products)',
    example: 456,
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  // @ValidateIf(
  //   (o) => o.product_variant_id !== undefined && o.product_variant_id !== null,
  // )
  product_variant_id?: number;

  @ApiProperty({
    description: 'Quantity',
    example: 2,
    minimum: 1,
  })
  @IsInt()
  @IsPositive()
  @Min(1)
  quantity: number;

  @ApiPropertyOptional({
    description: 'Store ID',
    example: 789,
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  store_id?: number;

  @ApiPropertyOptional({
    description: 'Services: the day to book (YYYY-MM-DD, Lagos time). Pick from the slots endpoint.',
    example: '2027-01-15',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  booking_date?: string;

  @ApiPropertyOptional({ description: 'Services: the slot start (HH:MM)', example: '10:30' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/)
  start_time?: string;

  @ApiPropertyOptional({
    description: 'Services: a note for the provider (what you need, access details…). Up to 500 characters.',
    example: 'Second floor, the gate code is 1234.',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value))
  @IsString()
  @MaxLength(500)
  booking_note?: string;
}

export class UpdateCartQuantityDto {
  @ApiProperty({
    description: 'The ID of the cart item',
    example: 1,
    type: Number,
  })
  @IsInt()
  @IsPositive()
  cart_item_id: number;

  @ApiProperty({
    description: 'New quantity',
    example: 3,
    minimum: 0,
    type: Number,
  })
  @IsInt()
  @Min(0)
  quantity: number;
}

