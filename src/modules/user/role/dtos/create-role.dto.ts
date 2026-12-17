import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateRoleDto {
  @IsString()
  @MaxLength(255)
  readonly name: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  description!: string;
}
