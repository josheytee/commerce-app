import { Sequelize } from 'sequelize-typescript';

/**
 * Top Rated: products with at least REVIEWS_TOP_RATED_MIN_REVIEWS published
 * reviews (default 3) come first, by average; then those with fewer
 * reviews, by average; then unrated ones. Ties: more reviews, newer, id.
 * So one 5-star review doesn't outrank an established 4.8 from 40 reviews.
 */
export function topRatedMinReviews(): number {
  const n = Number(process.env.REVIEWS_TOP_RATED_MIN_REVIEWS);
  return Number.isInteger(n) && n >= 1 ? n : 3;
}

export function topRatedOrder(alias = 'ProductModel'): any[] {
  return [
    [
      Sequelize.literal(
        `("${alias}"."total_ratings" >= ${topRatedMinReviews()})`,
      ),
      'DESC',
    ],
    ['average_rating', 'DESC'],
    ['total_ratings', 'DESC'],
    ['created_at', 'DESC'],
    ['id', 'DESC'],
  ];
}
