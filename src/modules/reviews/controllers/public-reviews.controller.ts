import { Controller, Get, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PublicReviewQueryDto,
  PublicReviewSummaryQueryDto,
} from '../dto/reviews.dto';
import { ReviewQueriesService } from '../review-queries.service';

/**
 * Published reviews of a product or of a business, for the storefront.
 * Reviewers appear as first name and last initial; nothing about their
 * account or order is returned.
 */
@ApiTags('Storefront · Reviews')
@Controller('reviews')
export class PublicReviewsController {
  constructor(private readonly reviews: ReviewQueriesService) {}

  @Get()
  @ApiOperation({
    summary: "A product's or a business's published reviews",
    description:
      'product_id or vendor_id; sort newest | highest | lowest; optional rating (stars).',
  })
  @ApiNotFoundResponse({
    description: 'Product or store not open to the public',
  })
  list(@Query() q: PublicReviewQueryDto) {
    return this.reviews.publicList(q);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Average rating, review count and star distribution',
  })
  @ApiNotFoundResponse({
    description: 'Product or store not open to the public',
  })
  summary(@Query() q: PublicReviewSummaryQueryDto) {
    return this.reviews.publicSummary(q);
  }
}
