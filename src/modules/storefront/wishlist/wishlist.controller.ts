import { Controller, Delete, ForbiddenException, Get, Param, ParseIntPipe, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { WishlistService } from './wishlist.service';

class WishlistQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 24;
}

const customerOf = (req: any): number => {
  const id = req.user?.customer?.id;
  if (!id) throw new ForbiddenException('Only customer accounts have a wishlist');
  return id;
};

@ApiTags('Storefront - Wishlist')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller('wishlist')
export class WishlistController {
  constructor(private readonly wishlist: WishlistService) {}

  @Get()
  @ApiOperation({ summary: 'Saved products, newest first, as product list items (meta.pagination)' })
  list(@Req() req, @Query() q: WishlistQueryDto) {
    return this.wishlist.list(customerOf(req), q.page, q.limit);
  }

  @Get('ids')
  @ApiOperation({ summary: 'Ids of saved products, for showing hearts on product cards' })
  async ids(@Req() req) {
    return { product_ids: await this.wishlist.visibleIds(customerOf(req)) };
  }

  @Put(':productId')
  @ApiOperation({ summary: 'Save a product (idempotent)' })
  save(@Req() req, @Param('productId', ParseIntPipe) productId: number) {
    return this.wishlist.save(customerOf(req), productId);
  }

  @Delete(':productId')
  @ApiOperation({ summary: 'Remove a saved product (idempotent)' })
  remove(@Req() req, @Param('productId', ParseIntPipe) productId: number) {
    return this.wishlist.remove(customerOf(req), productId);
  }
}
