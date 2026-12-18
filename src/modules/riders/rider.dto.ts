import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';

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

export class DeliveryQueueDto {
  @ApiPropertyOptional({ enum: ['requested', 'unassigned', 'active'], default: 'requested' })
  @IsOptional()
  @IsIn(['requested', 'unassigned', 'active'])
  state?: 'requested' | 'unassigned' | 'active';
}

export class VendorDeliveryQueueDto {
  @ApiPropertyOptional({ enum: ['to_dispatch', 'awaiting_pickup', 'out_for_delivery'], default: 'to_dispatch' })
  @IsOptional()
  @IsIn(['to_dispatch', 'awaiting_pickup', 'out_for_delivery'])
  state?: 'to_dispatch' | 'awaiting_pickup' | 'out_for_delivery';
}
