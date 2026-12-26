import { Injectable } from '@nestjs/common';
import { QueryTypes, Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';

const STARS = [1, 2, 3, 4, 5];
/** pg_advisory_xact_lock namespaces: one key per product / vendor. */
const LOCK_PRODUCT = 7301;
const LOCK_VENDOR = 7302;

/** Published reviews of order items are the only ones counted. */
const COUNTED = `r."status" = 'published' AND r."order_item_id" IS NOT NULL`;

const aggregateSelect = (key: 'product_id' | 'vendor_id', ids: string) => `
  SELECT x."id",
         COUNT(r."id")::int AS n,
         COALESCE(ROUND(AVG(r."rating")::numeric, 2), 0) AS avg,
         ${STARS.map((s) => `COUNT(r."id") FILTER (WHERE r."rating" = ${s})::int AS c${s}`).join(', ')}
    FROM "${key === 'product_id' ? 'products' : 'vendors'}" x
    LEFT JOIN "reviews" r ON r."${key}" = x."id" AND ${COUNTED}
   ${ids}
   GROUP BY x."id"`;

const SET_COUNTS = STARS.map((s) => `"rating_count_${s}" = a.c${s}`).join(', ');

/**
 * Product and vendor ratings, recomputed from the reviews table rather than
 * adjusted by +1/-1, so a retried or concurrent request can't double count.
 *
 * Callers run inside the transaction that changed the review. The advisory
 * locks (product, then vendor: always that order) make a second transaction
 * wait until the first commits; its recount, a new statement in READ
 * COMMITTED, then sees both reviews. A vendor's average is over its
 * individual reviews, not an average of product averages.
 */
@Injectable()
export class ReviewAggregatesService {
  constructor(private readonly sequelize: Sequelize) {}

  async refresh(
    productId: number | null,
    vendorId: number | null,
    t: Transaction,
  ): Promise<void> {
    if (productId) {
      await this.lock(LOCK_PRODUCT, productId, t);
      await this.sequelize.query(
        `UPDATE "products" p SET "total_ratings" = a.n, "average_rating" = a.avg, ${SET_COUNTS}
           FROM (${aggregateSelect('product_id', 'WHERE x."id" = :id')}) a WHERE p."id" = a."id"`,
        { replacements: { id: productId }, transaction: t },
      );
    }
    if (vendorId) {
      await this.lock(LOCK_VENDOR, vendorId, t);
      await this.sequelize.query(
        `UPDATE "vendors" v SET "total_ratings" = a.n, "total_reviews" = a.n, "rating_average" = a.avg, ${SET_COUNTS}
           FROM (${aggregateSelect('vendor_id', 'WHERE x."id" = :id')}) a WHERE v."id" = a."id"`,
        { replacements: { id: vendorId }, transaction: t },
      );
    }
  }

  /**
   * Every product and vendor, from scratch (backfill or repair). Returns how
   * many rows changed.
   */
  async recalculateAll(
    t: Transaction,
  ): Promise<{ products: number; vendors: number }> {
    const differs = (cols: string) =>
      `(${cols}, ${STARS.map((s) => `"rating_count_${s}"`).join(', ')}) IS DISTINCT FROM (a.n, ${cols.includes('total_reviews') ? 'a.n, ' : ''}a.avg, ${STARS.map((s) => `a.c${s}`).join(', ')})`;
    const [, products] = await this.sequelize.query(
      `UPDATE "products" p SET "total_ratings" = a.n, "average_rating" = a.avg, ${SET_COUNTS}
         FROM (${aggregateSelect('product_id', '')}) a
        WHERE p."id" = a."id" AND ${differs('"total_ratings", "average_rating"')}`,
      { transaction: t },
    );
    const [, vendors] = await this.sequelize.query(
      `UPDATE "vendors" v SET "total_ratings" = a.n, "total_reviews" = a.n, "rating_average" = a.avg, ${SET_COUNTS}
         FROM (${aggregateSelect('vendor_id', '')}) a
        WHERE v."id" = a."id" AND ${differs('"total_ratings", "total_reviews", "rating_average"')}`,
      { transaction: t },
    );
    return { products: rowCount(products), vendors: rowCount(vendors) };
  }

  private async lock(ns: number, id: number, t: Transaction) {
    await this.sequelize.query(`SELECT pg_advisory_xact_lock(:ns, :id)`, {
      replacements: { ns, id },
      type: QueryTypes.SELECT,
      transaction: t,
    });
  }
}

/** Rows an UPDATE touched (the pg dialect's second result is the result object or a count). */
function rowCount(meta: unknown): number {
  if (typeof meta === 'number') return meta;
  return Number((meta as { rowCount?: number })?.rowCount ?? 0);
}
