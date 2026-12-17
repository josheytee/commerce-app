import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export class CreateApiClientDto {
  @ApiProperty({ example: 'My storefront' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    example: ['https://shop.example.com'],
    description: 'Browser origins allowed to use the publishable key. Empty: any origin.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  allowed_origins?: string[];
}

export class UpdateApiClientDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  allowed_origins?: string[];
}

/** Platform admins can also set a client's rate limit. */
export class AdminCreateApiClientDto extends CreateApiClientDto {
  @ApiPropertyOptional({ description: 'Vendor the client belongs to; omit for a platform client' })
  @IsOptional()
  @IsInt()
  @Min(1)
  vendor_id?: number;

  @ApiPropertyOptional({ description: 'Requests per minute; null for the default' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(100_000)
  rate_limit_per_minute?: number | null;
}

export class AdminUpdateApiClientDto extends UpdateApiClientDto {
  @ApiPropertyOptional()
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(100_000)
  rate_limit_per_minute?: number | null;
}
