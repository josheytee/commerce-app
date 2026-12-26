import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { QueryTypes, UniqueConstraintError } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { ReviewModel } from 'src/infrastructure';
import { pageMeta } from 'src/modules/money/ledger.service';
import { ReviewTypeEnum } from 'src/shared';
import {
  CreateReviewDto,
  ReviewPageDto,
  UpdateReviewDto,
} from './dto/reviews.dto';
import { ReviewAggregatesService } from './review-aggregates.service';
import {
  REVIEW_BLOCK_MESSAGES,
  ReviewBlock,
  cleanReviewText,
  reviewBlock,
  reviewOrderSql,
} from './review-rules';

/** One order item with everything the eligibility rules need. */
const ITEM_FACTS = `
  SELECT oi."id" AS order_item_id, oi."order_id", oi."status" AS item_status,
         oi."fulfillment_type", oi."quantity", oi."refunded_quantity", oi."cancelled_quantity",
         oi."variant_id", oi."store_id",
         oi."product_variant_snapshot"->>'product_name' AS snapshot_product_name,
         oi."product_variant_snapshot"->>'variant_name' AS variant_name,
         o."customer_id", o."status" AS order_status, o."fulfillment_mode", o."vendor_id",
         COALESCE(pv."product_id", NULLIF(oi."product_variant_snapshot"->>'product_id', '')::int) AS product_id,
         p."name" AS product_name, p."slug" AS product_slug, p."product_type",
         (p."id" IS NULL OR p."deleted_at" IS NOT NULL) AS product_deleted,
         (p."removed_at" IS NOT NULL) AS product_removed,
         r."id" AS review_id
    FROM "order_items" oi
    JOIN "orders" o ON o."id" = oi."order_id"
    LEFT JOIN "product_variants" pv ON pv."id" = oi."variant_id"
    LEFT JOIN "products" p
      ON p."id" = COALESCE(pv."product_id", NULLIF(oi."product_variant_snapshot"->>'product_id', '')::int)
    LEFT JOIN "reviews" r ON r."order_item_id" = oi."id"`;

/** What a customer sees of their own review (status included). */
const OWN_REVIEW_COLUMNS = `
  r."id", r."rating", r."title", r."content", r."status", r."created_at", r."updated_at",
  r."order_id", r."order_item_id", r."product_id", r."variant_id"`;

type Facts = Record<string, any>;

@Injectable()
export class CustomerReviewsService {
  constructor(
    private readonly sequelize: Sequelize,
    private readonly aggregates: ReviewAggregatesService,
  ) {}

  /** Each item of the customer's order: can it be reviewed, and its review if any. */
  async orderItems(customerId: number, orderId: number) {
    const rows = await this.sequelize.query<Facts>(
      `${ITEM_FACTS} WHERE oi."order_id" = :orderId AND o."customer_id" = :customerId ORDER BY oi."id"`,
      { replacements: { orderId, customerId }, type: QueryTypes.SELECT },
    );
    if (!rows.length) {
      const [own] = await this.sequelize.query(
        `SELECT 1 FROM "orders" WHERE "id" = :orderId AND "customer_id" = :customerId`,
        { replacements: { orderId, customerId }, type: QueryTypes.SELECT },
      );
      if (!own) throw new NotFoundException(`Order ${orderId} not found`);
      return { items: [] };
    }
    const reviewIds = rows.map((r) => r.review_id).filter(Boolean);
    const reviews = reviewIds.length
      ? await this.sequelize.query<any>(
          `SELECT ${OWN_REVIEW_COLUMNS} FROM "reviews" r WHERE r."id" IN (:reviewIds)`,
          { replacements: { reviewIds }, type: QueryTypes.SELECT },
        )
      : [];
    const byId = new Map(reviews.map((r) => [r.id, r]));
    return {
      items: rows.map((f) => {
        const block = reviewBlock(this.facts(f));
        const review = f.review_id ? byId.get(f.review_id) : null;
        return {
          order_item_id: f.order_item_id,
          product_id: f.product_id,
          product_name: f.product_name ?? f.snapshot_product_name,
          variant_name: f.variant_name,
          can_review: block === null,
          reason: block,
          message: block ? REVIEW_BLOCK_MESSAGES[block] : null,
          // Editable while not removed by staff.
          can_edit: !!review && review.status !== 'removed',
          review: review ? this.ownView(review) : null,
        };
      }),
    };
  }

  async create(
    user: { id: number; customerId: number },
    orderId: number,
    itemId: number,
    dto: CreateReviewDto,
  ) {
    try {
      const id = await this.sequelize.transaction(async (t) => {
        // The item row lock queues a second tab's submission behind this one;
        // it then sees this review and gets 409 (the unique index backs this).
        const [f] = await this.sequelize.query<Facts>(
          `${ITEM_FACTS} WHERE oi."id" = :itemId AND oi."order_id" = :orderId FOR UPDATE OF oi`,
          {
            replacements: { itemId, orderId },
            type: QueryTypes.SELECT,
            transaction: t,
          },
        );
        if (!f || Number(f.customer_id) !== Number(user.customerId)) {
          throw new NotFoundException(
            `Item ${itemId} not found in order ${orderId}`,
          );
        }
        this.assertCanReview(reviewBlock(this.facts(f)));

        const review = await ReviewModel.create(
          {
            entity_type: ReviewTypeEnum.PRODUCT,
            entity_id: f.product_id,
            user_id: user.id,
            customer_id: user.customerId,
            order_id: orderId,
            order_item_id: itemId,
            product_id: f.product_id,
            variant_id: f.variant_id,
            vendor_id: f.vendor_id,
            store_id: f.store_id,
            rating: dto.rating,
            title: cleanReviewText(dto.title),
            content: cleanReviewText(dto.content),
            status: 'published',
            is_verified: true,
            is_approved: true,
            approved_at: new Date(),
          } as any,
          { transaction: t },
        );
        await this.aggregates.refresh(f.product_id, f.vendor_id, t);
        return review.id;
      });
      return this.own(user.customerId, id);
    } catch (e) {
      if (e instanceof UniqueConstraintError) {
        throw new ConflictException(REVIEW_BLOCK_MESSAGES.already_reviewed);
      }
      throw e;
    }
  }

  /** Change your own review's stars or text. Moderation status is kept; removed reviews are final. */
  async update(customerId: number, reviewId: number, dto: UpdateReviewDto) {
    if (
      dto.rating === undefined &&
      dto.title === undefined &&
      dto.content === undefined
    ) {
      throw new BadRequestException('Nothing to change');
    }
    await this.sequelize.transaction(async (t) => {
      const review = await ReviewModel.findOne({
        where: { id: reviewId, customer_id: customerId },
        lock: t.LOCK.UPDATE,
        transaction: t,
      });
      if (!review || !review.order_item_id)
        throw new NotFoundException('Review not found');
      if (review.status === 'removed') {
        throw new BadRequestException(
          'Ojalanta removed this review, so it can no longer be edited',
        );
      }
      const patch: Partial<ReviewModel> = {};
      if (dto.rating !== undefined) patch.rating = dto.rating;
      if (dto.title !== undefined) patch.title = cleanReviewText(dto.title);
      if (dto.content !== undefined)
        patch.content = cleanReviewText(dto.content);
      await review.update(patch, { transaction: t });
      await this.aggregates.refresh(review.product_id, review.vendor_id, t);
    });
    return this.own(customerId, reviewId);
  }

  /** The customer's reviews, newest first (any status: they see what staff hid). */
  async mine(customerId: number, q: ReviewPageDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 10;
    const where = `r."customer_id" = :customerId AND r."order_item_id" IS NOT NULL`;
    const [{ total }] = await this.sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total FROM "reviews" r WHERE ${where}`,
      { replacements: { customerId }, type: QueryTypes.SELECT },
    );
    const rows = await this.sequelize.query<any>(
      `SELECT ${OWN_REVIEW_COLUMNS},
              p."name" AS product_name, p."slug" AS product_slug, p."product_type",
              oi."product_variant_snapshot"->>'variant_name' AS variant_name,
              oi."product_variant_snapshot"->>'product_name' AS snapshot_product_name
         FROM "reviews" r
         LEFT JOIN "products" p ON p."id" = r."product_id"
         LEFT JOIN "order_items" oi ON oi."id" = r."order_item_id"
        WHERE ${where}
        ORDER BY ${reviewOrderSql(q.sort)}
        LIMIT :limit OFFSET :offset`,
      {
        replacements: { customerId, limit, offset: (page - 1) * limit },
        type: QueryTypes.SELECT,
      },
    );
    return {
      items: rows.map((r) => ({
        ...this.ownView(r),
        product: {
          id: r.product_id,
          name: r.product_name ?? r.snapshot_product_name,
          slug: r.product_slug,
        },
        variant_name: r.variant_name,
      })),
      meta: pageMeta(page, limit, Number(total)),
    };
  }

  private async own(customerId: number, reviewId: number) {
    const [row] = await this.sequelize.query<any>(
      `SELECT ${OWN_REVIEW_COLUMNS} FROM "reviews" r WHERE r."id" = :reviewId AND r."customer_id" = :customerId`,
      { replacements: { reviewId, customerId }, type: QueryTypes.SELECT },
    );
    if (!row) throw new NotFoundException('Review not found');
    return this.ownView(row);
  }

  private ownView(r: any) {
    return {
      id: r.id,
      rating: Number(r.rating),
      title: r.title,
      content: r.content,
      status: r.status,
      // Only the customer sees why it isn't public.
      hidden_by_ojalanta: r.status !== 'published',
      order_id: r.order_id,
      order_item_id: r.order_item_id,
      product_id: r.product_id,
      created_at: r.created_at,
      updated_at: r.updated_at,
      can_edit: r.status !== 'removed',
    };
  }

  private assertCanReview(block: ReviewBlock | null) {
    if (block === null) return;
    if (block === 'already_reviewed')
      throw new ConflictException(REVIEW_BLOCK_MESSAGES[block]);
    throw new BadRequestException(REVIEW_BLOCK_MESSAGES[block]);
  }

  private facts(f: Facts) {
    return {
      order_status: f.order_status,
      fulfillment_mode: f.fulfillment_mode,
      item_status: f.item_status,
      fulfillment_type: f.fulfillment_type,
      quantity: Number(f.quantity),
      refunded_quantity: Number(f.refunded_quantity),
      cancelled_quantity: Number(f.cancelled_quantity),
      product_id: f.product_id ? Number(f.product_id) : null,
      product_type: f.product_type,
      product_deleted: !!f.product_deleted,
      product_removed: !!f.product_removed,
      has_review: !!f.review_id,
    };
  }
}
