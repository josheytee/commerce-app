import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

export class CreateRiderDto {
  @ApiProperty({ example: 'rider@example.com', description: "The rider's existing account" })
  @IsEmail()
  @MaxLength(320)
  email: string;

  @ApiPropertyOptional({ example: 'Musa Bello' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: '+2348012345678' })
  @IsOptional()
  @Matches(/^\+?[0-9 ]{7,20}$/)
  phone?: string;
}

export class RiderActiveDto {
  @ApiProperty()
  @IsBoolean()
  is_active: boolean;
}

export class AssignRiderDto {
  @ApiProperty()
  @IsInt()
  @Min(1)
  rider_id: number;
}

export class RiderStatusDto {
  @ApiProperty({ enum: ['available', 'offline'] })
  @IsIn(['available', 'offline'])
  status: 'available' | 'offline';
}

export class RiderLocationDto {
  @ApiProperty({ example: 6.5244 })
  @IsLatitude()
  lat: number;

  @ApiProperty({ example: 3.3792 })
  @IsLongitude()
  lng: number;
}

export class DeliveryCodeDto {
  @ApiProperty({ example: '048213' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;
}

export class AdminDeliveryFilterDto {
  @ApiPropertyOptional({ description: "Only this business's orders" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ description: 'Order reference contains this' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class DeliveryQueueDto extends AdminDeliveryFilterDto {
  @ApiPropertyOptional({ enum: ['requested', 'unassigned', 'active'], default: 'requested' })
  @IsOptional()
  @IsIn(['requested', 'unassigned', 'active'])
  state?: 'requested' | 'unassigned' | 'active';

  @ApiPropertyOptional({ description: 'Active deliveries of this rider' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rider_id?: number;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class VendorDeliveryFilterDto {
  @ApiPropertyOptional({ description: "Only this store (must be the vendor's)" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  store_id?: number;

  @ApiPropertyOptional({ description: 'Order reference contains this' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class VendorDeliveryQueueDto extends VendorDeliveryFilterDto {
  @ApiPropertyOptional({ enum: ['to_dispatch', 'awaiting_pickup', 'out_for_delivery'], default: 'to_dispatch' })
  @IsOptional()
  @IsIn(['to_dispatch', 'awaiting_pickup', 'out_for_delivery'])
  state?: 'to_dispatch' | 'awaiting_pickup' | 'out_for_delivery';

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
