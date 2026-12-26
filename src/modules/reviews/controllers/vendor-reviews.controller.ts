import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { Permissions } from 'src/modules/user/permission/permissions.decorator';
import { PermissionsGuard } from 'src/modules/user/permission/permissions.guard';
import { VendorReviewQueryDto } from '../dto/reviews.dto';
import { ReviewQueriesService } from '../review-queries.service';

/**
 * Reviews of the business's products, read-only: vendors can't edit, hide
 * or delete reviews, or change ratings. PermissionsGuard scopes every route
 * to :vendorId (non-members get 404) and every query filters on it.
 */
@ApiTags('Vendor · Reviews')
@ApiBearerAuth()
@ApiParam({ name: 'vendorId', type: Number })
@UseGuards(TokenAuthGuard, PermissionsGuard)
@Controller('vendors/:vendorId/reviews')
export class VendorReviewsController {
  constructor(private readonly reviews: ReviewQueriesService) {}

  @Get('summary')
  @Permissions('product:view')
  @ApiOperation({
    summary: 'Store rating, star distribution and the products with reviews',
  })
  summary(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: Pick<VendorReviewQueryDto, 'store_id'>,
  ) {
    return this.reviews.vendorSummary(vendorId, {
      store_id: q.store_id ? Number(q.store_id) : undefined,
    });
  }

  @Get()
  @Permissions('product:view')
  @ApiOperation({
    summary:
      'Published reviews of your products: filter, search, sort, paginate',
  })
  list(
    @Param('vendorId', ParseIntPipe) vendorId: number,
    @Query() q: VendorReviewQueryDto,
  ) {
    return this.reviews.vendorList(vendorId, q);
  }
}
