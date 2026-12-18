import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
    IsEmail,
    IsString,
    MinLength,
    MaxLength,
    IsOptional,
    IsIn,
    Matches,
    ValidateIf,
} from 'class-validator';

/**
 * Sign-up. Either `name` (as the storefront sends it) or `first_name`
 * and `last_name`. A username is derived from the email when not given.
 * Unknown fields (e.g. a `role`) are stripped: sign-up always creates a
 * customer account.
 */
export class RegisterDto {
    @ApiProperty({ example: 'ade@ola.com' })
    @IsEmail()
    @MaxLength(255)
    email: string;

    @ApiProperty({ example: 'a-long-password', minLength: 8 })
    @IsString()
    @MinLength(8)
    @MaxLength(128)
    password: string;

    @ApiPropertyOptional({ example: 'Ade Ola', description: 'Full name; alternative to first_name/last_name' })
    @ValidateIf((o) => !o.first_name)
    @IsString()
    @MinLength(1)
    @MaxLength(120)
    name?: string;

    @ApiPropertyOptional({ example: 'Ade' })
    @ValidateIf((o) => !o.name)
    @IsString()
    @MinLength(1)
    @MaxLength(60)
    first_name?: string;

    @ApiPropertyOptional({ example: 'Ola' })
    @IsOptional()
    @IsString()
    @MaxLength(60)
    last_name?: string;

    @ApiPropertyOptional({ example: 'adeola' })
    @IsOptional()
    @Matches(/^[a-zA-Z0-9_.-]{3,40}$/)
    username?: string;

    @ApiPropertyOptional({ enum: ['male', 'female'] })
    @IsOptional()
    @IsIn(['male', 'female'])
    gender?: string;

    @ApiPropertyOptional({ example: '+2348012345678' })
    @IsOptional()
    @Matches(/^\+?[0-9 ()-]{7,20}$/)
    phone_number?: string;
}
