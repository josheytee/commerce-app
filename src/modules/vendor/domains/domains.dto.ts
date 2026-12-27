import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class AddDomainDto {
  @ApiProperty({
    example: 'shop.mybrand.com',
    description: 'The domain (or subdomain) to connect',
  })
  @IsString()
  @MaxLength(300)
  hostname: string;
}
