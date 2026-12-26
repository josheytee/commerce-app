import {
  cleanReviewText,
  distributionOf,
  reviewBlock,
  reviewOrderSql,
  reviewerName,
  ReviewItemFacts,
} from './review-rules';

const delivered: ReviewItemFacts = {
  order_status: 'delivered',
  fulfillment_mode: 'delivery',
  item_status: 'delivered',
  fulfillment_type: 'physical',
  quantity: 2,
  refunded_quantity: 0,
  cancelled_quantity: 0,
  product_id: 7,
  product_type: 'simple',
  product_deleted: false,
  product_removed: false,
  has_review: false,
};

describe('reviewBlock', () => {
  it('allows delivered and completed products (pickup and digital complete without "delivered")', () => {
    expect(reviewBlock(delivered)).toBeNull();
    expect(
      reviewBlock({
        ...delivered,
        order_status: 'completed',
        item_status: 'completed',
      }),
    ).toBeNull();
    expect(
      reviewBlock({
        ...delivered,
        fulfillment_mode: 'pickup',
        order_status: 'completed',
        item_status: 'completed',
      }),
    ).toBeNull();
    expect(
      reviewBlock({
        ...delivered,
        fulfillment_mode: 'digital',
        fulfillment_type: 'digital',
        product_type: 'digital',
        order_status: 'completed',
        item_status: 'completed',
      }),
    ).toBeNull();
  });

  it('waits for delivery', () => {
    for (const order_status of [
      'pending_payment',
      'confirmed',
      'processing',
      'ready_for_pickup',
      'out_for_delivery',
    ]) {
      expect(
        reviewBlock({ ...delivered, order_status, item_status: 'pending' }),
      ).toBe('not_delivered');
    }
    expect(reviewBlock({ ...delivered, item_status: 'shipped' })).toBe(
      'not_delivered',
    );
  });

  it('refuses cancelled, refunded and fully cancelled-or-refunded items', () => {
    expect(reviewBlock({ ...delivered, order_status: 'cancelled' })).toBe(
      'cancelled',
    );
    expect(reviewBlock({ ...delivered, order_status: 'refunded' })).toBe(
      'cancelled',
    );
    expect(reviewBlock({ ...delivered, item_status: 'refunded' })).toBe(
      'cancelled',
    );
    expect(
      reviewBlock({
        ...delivered,
        refunded_quantity: 1,
        cancelled_quantity: 1,
      }),
    ).toBe('cancelled');
    expect(reviewBlock({ ...delivered, refunded_quantity: 1 })).toBeNull();
  });

  it('keeps service bookings out (they need their own review design)', () => {
    expect(
      reviewBlock({
        ...delivered,
        fulfillment_mode: 'appointment',
        order_status: 'completed',
        item_status: 'completed',
      }),
    ).toBe('service');
    expect(reviewBlock({ ...delivered, fulfillment_type: 'service' })).toBe(
      'service',
    );
    expect(reviewBlock({ ...delivered, product_type: 'service' })).toBe(
      'service',
    );
    // Even when already reviewed somehow, a booking stays "service"
    expect(
      reviewBlock({ ...delivered, product_type: 'service', has_review: true }),
    ).toBe('service');
  });

  it('one review per item; the product must still exist', () => {
    expect(reviewBlock({ ...delivered, has_review: true })).toBe(
      'already_reviewed',
    );
    expect(reviewBlock({ ...delivered, product_deleted: true })).toBe(
      'product_unavailable',
    );
    expect(reviewBlock({ ...delivered, product_removed: true })).toBe(
      'product_unavailable',
    );
    expect(reviewBlock({ ...delivered, product_id: null })).toBe(
      'product_unavailable',
    );
  });
});

describe('reviewerName', () => {
  it('first name and last initial only', () => {
    expect(reviewerName('adaeze', 'okafor')).toBe('Adaeze O.');
    expect(reviewerName('  Tunde  Bakare ', null)).toBe('Tunde');
    expect(reviewerName(null, 'Okafor')).toBe('Ojalanta customer');
    expect(reviewerName('', '')).toBe('Ojalanta customer');
  });
});

describe('cleanReviewText', () => {
  it('trims, limits blank lines, and makes empty null', () => {
    expect(cleanReviewText('  hi  ')).toBe('hi');
    expect(cleanReviewText('a\r\n\r\n\r\n\r\nb')).toBe('a\n\nb');
    expect(cleanReviewText('   ')).toBeNull();
    expect(cleanReviewText(undefined)).toBeNull();
  });
});

describe('review lists', () => {
  it('sorts with stable tie-breaks', () => {
    expect(reviewOrderSql('highest')).toBe(
      'r."rating" DESC, r."created_at" DESC, r."id" DESC',
    );
    expect(reviewOrderSql('lowest')).toBe(
      'r."rating" ASC, r."created_at" DESC, r."id" DESC',
    );
    expect(reviewOrderSql('anything')).toBe('r."created_at" DESC, r."id" DESC');
  });

  it('reads the star distribution', () => {
    expect(distributionOf({ rating_count_5: 3, rating_count_1: '2' })).toEqual({
      5: 3,
      4: 0,
      3: 0,
      2: 0,
      1: 2,
    });
    expect(distributionOf(null)).toEqual({ 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 });
  });
});
