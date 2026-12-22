import {
  ApiHideProperty,
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PartialType,
} from '@nestjs/swagger';
import {
  IsString,
  IsEmail,
  IsOptional,
  IsNumber,
  IsInt,
  IsPositive,
  IsEnum,
  IsArray,
  IsBoolean,
  IsObject,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { VendorStatusEnum } from 'src/shared';

export class CreateVendorDto {
  @ApiProperty({
    example: 'Tech World',
    description: 'Name of the business',
  })
  @IsString()
  business_name: string;

  @ApiProperty({
    example: 'tech-world',
    description: 'Slug of the business',
  })
  @IsString()
  slug: string;

  @ApiProperty({
    example: '+2348012345678',
    description: 'Business phone number',
    maxLength: 20,
  })
  @IsString()
  @MaxLength(20)
  business_phone: string;

  @ApiPropertyOptional({
    example: 'contact@techworld.com',
  })
  @IsEmail()
  @IsOptional()
  business_email?: string;

  @ApiPropertyOptional({
    example: 'We sell gadgets and electronics',
  })
  @IsString()
  @IsOptional()
  business_description?: string;

  @ApiPropertyOptional({
    example: 'Top gadgets store',
  })
  @IsString()
  @IsOptional()
  business_short_description?: string;

  @ApiPropertyOptional({
    example: '12 Allen Avenue, Lagos',
  })
  @IsString()
  @IsOptional()
  business_address?: string;

  @ApiPropertyOptional({
    example: 'https://techworld.com',
  })
  @IsString()
  @IsOptional()
  business_website?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.com/logo.png',
  })
  @IsString()
  @IsOptional()
  logo_url?: string;

  @ApiPropertyOptional({
    example: 'https://cdn.com/banner.png',
  })
  @IsString()
  @IsOptional()
  cover_image_url?: string;

  @ApiPropertyOptional({
    example: 4.5,
    minimum: 0,
    maximum: 5,
  })
  @IsNumber()
  @Min(0)
  @Max(5)
  @IsOptional()
  rating_average?: number;

  @ApiPropertyOptional({ example: 120 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  total_ratings?: number;

  @ApiPropertyOptional({ example: 45 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  total_reviews?: number;

  @ApiPropertyOptional({
    example: { monday: '9am - 5pm' },
    description: 'Business operating hours',
  })
  @IsObject()
  @IsOptional()
  business_hours?: Record<string, any>;

  @ApiPropertyOptional({
    example: { instagram: '@techworld' },
  })
  @IsObject()
  @IsOptional()
  social_media?: Record<string, any>;

  @ApiPropertyOptional({
    example: ['repair', 'delivery'],
  })
  @IsArray()
  @IsOptional()
  business_services?: string[];

  @ApiPropertyOptional({
    example: ['card', 'transfer'],
  })
  @IsArray()
  @IsOptional()
  payment_methods?: string[];

  @ApiPropertyOptional({
    example: ['pickup', 'delivery'],
  })
  @IsArray()
  @IsOptional()
  delivery_options?: string[];

  @ApiPropertyOptional({
    enum: VendorStatusEnum,
    example: VendorStatusEnum.PENDING,
  })
  @IsEnum(VendorStatusEnum)
  @IsOptional()
  status?: VendorStatusEnum;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  is_verified?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  @IsOptional()
  is_default?: boolean;

  @ApiPropertyOptional({ example: 'TIN123456' })
  @IsString()
  @IsOptional()
  tax_id?: string;

  @ApiPropertyOptional({ example: 'RC123456' })
  @IsString()
  @IsOptional()
  registration_number?: string;

  // @ApiPropertyOptional({
  //   example: { theme: 'dark' },
  // })
  // @IsObject()
  // @IsOptional()
  // settings?: Record<string, any>;

  // @ApiPropertyOptional({
  //   example: { source: 'mobile_app' },
  // })
  // @IsObject()
  // @IsOptional()
  // metadata?: Record<string, any>;

  @ApiProperty({
    example: 1,
    description: 'User ID linked to this vendor',
  })
  @IsNumber()
  @ApiHideProperty()
  user_id: number;

  // Required: vendors.category_id is NOT NULL once categories are seeded
  // (a business without one failed with a 500). Must be a listed category.
  @ApiProperty({
    example: 2,
    description: 'Category ID (one of the listed categories)',
  })
  @IsInt()
  @IsPositive()
  category_id: number;
}

/**
 * Fields a vendor must never set on itself. Verification and status are
 * decided by the platform; ratings are computed; ownership comes from the
 * authenticated user; the default vendor is chosen via set-as-default.
 */
export const VENDOR_PROTECTED_FIELDS = [
  'id',
  'user_id',
  'status',
  'is_verified',
  'verified_at',
  'submitted_at',
  'reviewed_at',
  'rejection_reason',
  'is_default',
  'rating_average',
  'total_ratings',
  'total_reviews',
  'created_at',
  'updated_at',
  'deleted_at',
] as const;

/** Body for POST /vendors. */
export class OnboardVendorDto extends OmitType(CreateVendorDto, [
  'user_id',
  'status',
  'is_verified',
  'is_default',
  'rating_average',
  'total_ratings',
  'total_reviews',
] as const) { }

/** Body for PATCH /vendors/:id. */
export class UpdateVendorDto extends PartialType(OnboardVendorDto) { }

export function stripVendorProtectedFields<T extends object>(data: T): Partial<T> {
  const copy: any = { ...data };
  for (const field of VENDOR_PROTECTED_FIELDS) delete copy[field];
  return copy;
}
