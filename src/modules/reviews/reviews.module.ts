import { Module } from '@nestjs/common';
import { AdminReviewsController } from './controllers/admin-reviews.controller';
import { CustomerReviewsController } from './controllers/customer-reviews.controller';
import { PublicReviewsController } from './controllers/public-reviews.controller';
import { VendorReviewsController } from './controllers/vendor-reviews.controller';
import { CustomerReviewsService } from './customer-reviews.service';
import { ReviewAggregatesService } from './review-aggregates.service';
import { ReviewModerationService } from './review-moderation.service';
import { ReviewQueriesService } from './review-queries.service';

/** Verified-purchase product reviews and ratings (customers, storefront, vendors, staff). */
@Module({
  controllers: [
    CustomerReviewsController,
    PublicReviewsController,
    VendorReviewsController,
    AdminReviewsController,
  ],
  providers: [
    CustomerReviewsService,
    ReviewQueriesService,
    ReviewModerationService,
    ReviewAggregatesService,
  ],
  exports: [ReviewAggregatesService],
})
export class ReviewsModule {}
