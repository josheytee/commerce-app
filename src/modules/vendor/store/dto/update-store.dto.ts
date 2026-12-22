import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsInt, IsOptional, IsPositive } from 'class-validator';
import { CreateStoreDto } from './create-store.dto';

export class UpdateStoreDto extends PartialType(CreateStoreDto) {
  @ApiPropertyOptional({
    example: 12,
    nullable: true,
    description: "Which of this store's own addresses is its main one (null unlinks). Any other address is refused.",
  })
  @IsOptional()
  @IsInt()
  @IsPositive()
  address_id?: number | null;
}
