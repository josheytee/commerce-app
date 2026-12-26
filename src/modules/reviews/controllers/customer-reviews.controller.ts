import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { AuthenticatedRequest, requireCustomerId } from 'src/modules/auth';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import {
  CreateReviewDto,
  ReviewPageDto,
  UpdateReviewDto,
} from '../dto/reviews.dto';
import { CustomerReviewsService } from '../customer-reviews.service';

/**
 * A signed-in customer's reviews of products they bought. Every route is
 * scoped to the caller's own orders and reviews (others' are 404).
 */
@ApiTags('Customer · Reviews')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard)
@Controller()
export class CustomerReviewsController {
  constructor(private readonly reviews: CustomerReviewsService) {}

  @Get('orders/:orderId/reviews')
  @ApiOperation({
    summary: 'Review state of each item in your order',
    description:
      'can_review, the reason when not (not_delivered, cancelled, service, product_unavailable, already_reviewed) and your review if you wrote one.',
  })
  @ApiNotFoundResponse({ description: 'Not your order' })
  orderItems(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
  ) {
    return this.reviews.orderItems(requireCustomerId(req), orderId);
  }

  @Post('orders/:orderId/items/:itemId/review')
  @ApiOperation({
    summary: 'Review a delivered item (1-5 stars, optional title and text)',
    description: 'Published at once. One review per order item.',
  })
  @ApiNotFoundResponse({
    description: 'Not your order, or the item is not in it',
  })
  @ApiBadRequestResponse({
    description:
      'Not delivered, cancelled or refunded, a booking, or the product is gone',
  })
  @ApiConflictResponse({ description: 'Already reviewed' })
  create(
    @Req() req: AuthenticatedRequest,
    @Param('orderId', ParseIntPipe) orderId: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviews.create(
      { id: req.user.id, customerId: requireCustomerId(req) },
      orderId,
      itemId,
      dto,
    );
  }

  @Get('reviews/mine')
  @ApiOperation({ summary: 'Your reviews, any status' })
  mine(@Req() req: AuthenticatedRequest, @Query() q: ReviewPageDto) {
    return this.reviews.mine(requireCustomerId(req), q);
  }

  @Patch('reviews/mine/:reviewId')
  @ApiOperation({
    summary: 'Edit your review (stars, title, text)',
    description:
      'Not possible once Ojalanta removed it. Hidden reviews stay hidden.',
  })
  @ApiNotFoundResponse({ description: 'Not your review' })
  update(
    @Req() req: AuthenticatedRequest,
    @Param('reviewId', ParseIntPipe) reviewId: number,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviews.update(requireCustomerId(req), reviewId, dto);
  }
}
