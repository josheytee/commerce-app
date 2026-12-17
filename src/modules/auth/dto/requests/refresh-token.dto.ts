import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class RefreshTokenDto {
    @ApiProperty({ description: 'The refresh_token from login or the last refresh' })
    @IsString()
    @MaxLength(200)
    refresh_token: string;
}
