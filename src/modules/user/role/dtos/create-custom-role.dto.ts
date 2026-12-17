import { ArrayUnique, IsArray, IsInt, IsPositive, IsString, MaxLength } from 'class-validator';

export class CreateCustomRoleDto {
  @IsString()
  @MaxLength(255)
  readonly name: string;

  @IsInt()
  @IsPositive()
  readonly vendor_id: number;

  @IsArray()
  @ArrayUnique()
  @IsInt({ each: true })
  readonly permissionIds: number[];
}
