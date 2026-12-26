import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { QueryTypes } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { AuditLogModel, ProductModel, VendorModel } from 'src/infrastructure';
import {
  productCanSell,
  vendorCanSell,
} from 'src/infrastructure/database/selling-vendor';
import { pageMeta } from 'src/modules/money/ledger.service';
import { productPublicPath } from 'src/modules/public-links/public-slug';
import {
  assertRange,
  assertVendorStore,
  likePattern,
  pushRange,
} from 'src/shared/listing/listing-query';
import {
  PublicReviewQueryDto,
  PublicReviewSummaryQueryDto,
  StaffReviewFilterDto,
  StaffReviewQueryDto,
  VendorReviewQueryDto,
} from './dto/reviews.dto';
import { distributionOf, reviewOrderSql, reviewerName } from './review-rules';

const STARS = [1, 2, 3, 4, 5];
/** Reviews counted in ratings and shown in public: published order-item reviews. */
const PUBLISHED = `r."status" = 'published' AND r."order_item_id" IS NOT NULL`;

/** The product's first image, for review cards. */
const PRODUCT_IMAGE = `(SELECT m."url" FROM "media" m
   WHERE m."entity_type" = 'product' AND m."entity_id" = p."id"
     AND m."type" IN ('product_image', 'product_gallery')
   ORDER BY m."is_primary" DESC, m."sort_order" ASC, m."id" ASC LIMIT 1)`;

/** Whether the product page is open to the public right now. */
const PRODUCT_PUBLIC = `(p."deleted_at" IS NULL AND p."removed_at" IS NULL AND p."status" = 'published'
   AND p."is_active" AND EXISTS (SELECT 1 FROM "stores" s WHERE s."id" = p."store_id" AND s."status" = 'active' AND s."deleted_at" IS NULL))`;

const REVIEW_FROM = `
  FROM "reviews" r
  JOIN "products" p ON p."id" = r."product_id"
  LEFT JOIN "users" u ON u."id" = r."user_id"
  LEFT JOIN "order_items" oi ON oi."id" = r."order_item_id"`;

/** Columns every list needs; callers add their own. */
const REVIEW_COLUMNS = `
  r."id", r."rating", r."title", r."content", r."status", r."created_at", r."updated_at",
  r."product_id", r."vendor_id", r."store_id",
  u."first_name", u."last_name",
  oi."product_variant_snapshot"->>'variant_name' AS variant_name,
  p."name" AS product_name, p."slug" AS product_slug, p."product_type",
  ${PRODUCT_IMAGE} AS product_image,
  ${PRODUCT_PUBLIC} AS product_public`;

const aggregateColumns = `
  COUNT(r."id")::int AS n,
  COALESCE(ROUND(AVG(r."rating")::numeric, 2), 0) AS avg,
  ${STARS.map((s) => `COUNT(r."id") FILTER (WHERE r."rating" = ${s})::int AS rating_count_${s}`).join(', ')}`;

const summaryOf = (
  avg: unknown,
  n: unknown,
  row: Record<string, unknown> | null,
) => ({
  average_rating: Number(n) > 0 ? Number(Number(avg).toFixed(2)) : null,
  review_count: Number(n) || 0,
  distribution: distributionOf(row),
});

/** An edit more than a minute after posting shows as "edited". */
const edited = (r: any) =>
  new Date(r.updated_at).getTime() - new Date(r.created_at).getTime() > 60_000;

@Injectable()
export class ReviewQueriesService {
  constructor(private readonly sequelize: Sequelize) {}

  // ---------------------------------------------------------------- public

  /** One product's or one business's published reviews; nothing about the account or order. */
  async publicList(q: PublicReviewQueryDto) {
    const target = await this.publicTarget(q);
    const page = q.page ?? 1;
    const limit = q.limit ?? 10;
    const where = [PUBLISHED, `r."${target.key}" = :id`];
    const r: Record<string, unknown> = { id: target.id };
    if (q.rating) {
      where.push(`r."rating" = :rating`);
      r.rating = q.rating;
    }
    const { rows, total } = await this.page(where, r, page, limit, q.sort);
    return {
      items: rows.map((row) => this.publicView(row)),
      meta: pageMeta(page, limit, total),
    };
  }

  /** Average, count and star distribution (the stored figures the cards and filters use). */
  async publicSummary(q: PublicReviewSummaryQueryDto) {
    const target = await this.publicTarget(q);
    if (target.key === 'product_id') {
      const p = await ProductModel.findByPk(target.id, { raw: true });
      return {
        product_id: target.id,
        ...summaryOf(p?.average_rating, p?.total_ratings, p as any),
      };
    }
    const v = await VendorModel.findByPk(target.id, { raw: true });
    return {
      vendor_id: target.id,
      ...summaryOf(v?.rating_average, v?.total_reviews, v as any),
    };
  }

  private async publicTarget(q: { product_id?: number; vendor_id?: number }) {
    if (!!q.product_id === !!q.vendor_id) {
      throw new BadRequestException(
        'Give product_id or vendor_id (one of them)',
      );
    }
    if (q.product_id) {
      const product = await ProductModel.findByPk(q.product_id, {
        attributes: [
          'id',
          'vendor_id',
          'store_id',
          'removed_at',
          'status',
          'is_active',
        ],
      });
      if (!product || !(await productCanSell(product))) {
        throw new NotFoundException('Product not found');
      }
      return { key: 'product_id' as const, id: product.id };
    }
    if (!(await vendorCanSell(q.vendor_id)))
      throw new NotFoundException('Store not found');
    return { key: 'vendor_id' as const, id: q.vendor_id! };
  }

  private publicView(r: any) {
    return {
      id: r.id,
      rating: Number(r.rating),
      title: r.title,
      content: r.content,
      created_at: r.created_at,
      edited: edited(r),
      reviewer_name: reviewerName(r.first_name, r.last_name),
      verified_purchase: true,
      variant_name: r.variant_name || null,
      product: {
        id: r.product_id,
        name: r.product_name,
        // Only link to products the public can open.
        path: r.product_public
          ? productPublicPath({
              slug: r.product_slug,
              product_type: r.product_type,
            })
          : null,
        image: r.product_public ? r.product_image : null,
      },
    };
  }

  // ---------------------------------------------------------------- vendor

  /** The business's published reviews (read-only in Shop Admin). */
  async vendorList(vendorId: number, q: VendorReviewQueryDto) {
    await assertVendorStore(vendorId, q.store_id);
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const { where, r } = this.vendorWhere(vendorId, q);
    const { rows, total } = await this.page(where, r, page, limit, q.sort);
    return {
      items: rows.map((row) => ({
        ...this.publicView(row),
        store_id: row.store_id,
        product: {
          id: row.product_id,
          name: row.product_name,
          slug: row.product_slug,
          image: row.product_image,
          path: row.product_public
            ? productPublicPath({
                slug: row.product_slug,
                product_type: row.product_type,
              })
            : null,
        },
      })),
      meta: pageMeta(page, limit, total),
    };
  }

  /** Store rating (optionally one store's) and the products that have reviews, for the filter. */
  async vendorSummary(vendorId: number, q: { store_id?: number }) {
    await assertVendorStore(vendorId, q.store_id);
    const { where, r } = this.vendorWhere(vendorId, { store_id: q.store_id });
    const [agg] = await this.sequelize.query<any>(
      `SELECT ${aggregateColumns} FROM "reviews" r WHERE ${where.join(' AND ')}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const products = await this.sequelize.query<any>(
      `SELECT p."id", p."name", COUNT(r."id")::int AS review_count,
              ROUND(AVG(r."rating")::numeric, 2) AS average_rating
         FROM "reviews" r JOIN "products" p ON p."id" = r."product_id"
        WHERE ${where.join(' AND ')}
        GROUP BY p."id", p."name"
        ORDER BY p."name" ASC, p."id" ASC
        LIMIT 500`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    return {
      ...summaryOf(agg?.avg, agg?.n, agg),
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        review_count: Number(p.review_count),
        average_rating: Number(p.average_rating),
      })),
    };
  }

  private vendorWhere(vendorId: number, q: Partial<VendorReviewQueryDto>) {
    const where = [PUBLISHED, `r."vendor_id" = :vendorId`];
    const r: Record<string, unknown> = { vendorId };
    if (q.store_id) {
      where.push(`r."store_id" = :storeId`);
      r.storeId = q.store_id;
    }
    if (q.product_id) {
      where.push(`r."product_id" = :productId`);
      r.productId = q.product_id;
    }
    if (q.rating) {
      where.push(`r."rating" = :rating`);
      r.rating = q.rating;
    }
    const search = q.search?.trim();
    if (search) {
      r.search = likePattern(search);
      where.push(
        `(r."content" ILIKE :search OR r."title" ILIKE :search OR EXISTS (
           SELECT 1 FROM "products" sp WHERE sp."id" = r."product_id" AND sp."name" ILIKE :search))`,
      );
    }
    return { where, r };
  }

  // ---------------------------------------------------------------- staff

  async staffList(q: StaffReviewQueryDto) {
    assertRange(q);
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const { where, r } = this.staffWhere(q);
    if (q.status) {
      where.push(`r."status" = :status`);
      r.status = q.status;
    }
    const { rows, total } = await this.page(
      where,
      r,
      page,
      limit,
      q.sort,
      `,
      v."business_name" AS vendor_name, r."moderated_at", r."moderation_reason", r."order_id",
      u."email" AS customer_email`,
      `LEFT JOIN "vendors" v ON v."id" = r."vendor_id"`,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        rating: Number(row.rating),
        title: row.title,
        content: row.content,
        status: row.status,
        created_at: row.created_at,
        edited: edited(row),
        moderated_at: row.moderated_at,
        moderation_reason: row.moderation_reason,
        order_id: row.order_id,
        variant_name: row.variant_name,
        customer: {
          name: fullName(row.first_name, row.last_name),
          email: row.customer_email,
        },
        product: {
          id: row.product_id,
          name: row.product_name,
          image: row.product_image,
        },
        vendor: { id: row.vendor_id, name: row.vendor_name },
      })),
      meta: pageMeta(page, limit, total),
    };
  }

  /** Counts by status and, over published reviews, the platform average and stars. */
  async staffSummary(q: StaffReviewFilterDto) {
    assertRange(q);
    const { where, r } = this.staffWhere(q);
    const [row] = await this.sequelize.query<any>(
      `SELECT COUNT(*) FILTER (WHERE r."status" = 'published')::int AS published,
              COUNT(*) FILTER (WHERE r."status" = 'hidden')::int AS hidden,
              COUNT(*) FILTER (WHERE r."status" = 'removed')::int AS removed,
              COALESCE(ROUND(AVG(r."rating") FILTER (WHERE r."status" = 'published')::numeric, 2), 0) AS avg,
              ${STARS.map((s) => `COUNT(*) FILTER (WHERE r."status" = 'published' AND r."rating" = ${s})::int AS rating_count_${s}`).join(', ')}
         ${REVIEW_FROM}
         LEFT JOIN "vendors" v ON v."id" = r."vendor_id"
        WHERE ${where.join(' AND ')}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    return {
      total: row.published + row.hidden + row.removed,
      published: row.published,
      hidden: row.hidden,
      removed: row.removed,
      ...summaryOf(row.avg, row.published, row),
    };
  }

  /** Everything about one review, with its order and moderation history. */
  async staffGet(id: number) {
    const [row] = await this.sequelize.query<any>(
      `SELECT ${REVIEW_COLUMNS}, r."order_id", r."order_item_id", r."customer_id",
              r."moderated_at", r."moderated_by", r."moderation_reason",
              u."email" AS customer_email, u."id" AS user_id,
              v."business_name" AS vendor_name, st."name" AS store_name,
              o."order_reference", o."status" AS order_status, o."delivered_at", o."completed_at",
              o."created_at" AS ordered_at,
              oi."quantity", oi."unit_price", oi."status" AS item_status,
              mu."first_name" AS mod_first, mu."last_name" AS mod_last, mu."email" AS mod_email
         ${REVIEW_FROM}
         LEFT JOIN "vendors" v ON v."id" = r."vendor_id"
         LEFT JOIN "stores" st ON st."id" = r."store_id"
         LEFT JOIN "orders" o ON o."id" = r."order_id"
         LEFT JOIN "users" mu ON mu."id" = r."moderated_by"
        WHERE r."id" = :id AND r."order_item_id" IS NOT NULL`,
      { replacements: { id }, type: QueryTypes.SELECT },
    );
    if (!row) throw new NotFoundException(`Review ${id} not found`);
    return {
      id: row.id,
      rating: Number(row.rating),
      title: row.title,
      content: row.content,
      status: row.status,
      created_at: row.created_at,
      updated_at: row.updated_at,
      edited: edited(row),
      public_name: reviewerName(row.first_name, row.last_name),
      customer: {
        id: row.customer_id,
        name: fullName(row.first_name, row.last_name),
        email: row.customer_email,
      },
      product: {
        id: row.product_id,
        name: row.product_name,
        image: row.product_image,
        path: row.product_public
          ? productPublicPath({
              slug: row.product_slug,
              product_type: row.product_type,
            })
          : null,
      },
      variant_name: row.variant_name,
      vendor: { id: row.vendor_id, name: row.vendor_name },
      store: { id: row.store_id, name: row.store_name },
      order: {
        id: row.order_id,
        reference: row.order_reference,
        status: row.order_status,
        ordered_at: row.ordered_at,
        delivered_at: row.delivered_at,
        completed_at: row.completed_at,
        item: {
          id: row.order_item_id,
          quantity: Number(row.quantity),
          unit_price: row.unit_price,
          status: row.item_status,
        },
      },
      moderation: row.moderated_at
        ? {
            at: row.moderated_at,
            reason: row.moderation_reason,
            by: {
              id: row.moderated_by,
              name: fullName(row.mod_first, row.mod_last) || row.mod_email,
            },
          }
        : null,
    };
  }

  history(id: number) {
    return AuditLogModel.findAll({
      where: { entity: 'review', entity_id: id },
      order: [
        ['created_at', 'DESC'],
        ['id', 'DESC'],
      ],
    });
  }

  private staffWhere(q: StaffReviewFilterDto) {
    const where = [`r."order_item_id" IS NOT NULL`];
    const r: Record<string, unknown> = {};
    if (q.product_id) {
      where.push(`r."product_id" = :productId`);
      r.productId = q.product_id;
    }
    if (q.vendor_id) {
      where.push(`r."vendor_id" = :vendorId`);
      r.vendorId = q.vendor_id;
    }
    if (q.rating) {
      where.push(`r."rating" = :rating`);
      r.rating = q.rating;
    }
    pushRange(where, r, `r."created_at"`, q);
    const search = q.search?.trim();
    if (search) {
      r.search = likePattern(search);
      const match = [
        `r."content" ILIKE :search`,
        `r."title" ILIKE :search`,
        `p."name" ILIKE :search`,
        `v."business_name" ILIKE :search`,
        `CONCAT_WS(' ', u."first_name", u."last_name") ILIKE :search`,
        `u."email" ILIKE :search`,
      ];
      if (/^\d{1,9}$/.test(search)) {
        r.searchId = Number(search);
        match.push(`r."id" = :searchId`);
      }
      where.push(`(${match.join(' OR ')})`);
    }
    return { where, r };
  }

  // ---------------------------------------------------------------- shared

  private async page(
    where: string[],
    r: Record<string, unknown>,
    page: number,
    limit: number,
    sort?: string,
    extraColumns = '',
    extraJoins = '',
  ) {
    // Staff search reaches vendor names, so the staff list joins vendors.
    const joins = `${REVIEW_FROM} ${extraJoins || (where.some((w) => w.includes('v."business_name"')) ? 'LEFT JOIN "vendors" v ON v."id" = r."vendor_id"' : '')}`;
    const whereSql = where.join(' AND ');
    const [{ total }] = await this.sequelize.query<{ total: string }>(
      `SELECT COUNT(*) AS total ${joins} WHERE ${whereSql}`,
      { replacements: r, type: QueryTypes.SELECT },
    );
    const rows = await this.sequelize.query<any>(
      `SELECT ${REVIEW_COLUMNS}${extraColumns} ${joins}
        WHERE ${whereSql}
        ORDER BY ${reviewOrderSql(sort)}
        LIMIT :limit OFFSET :offset`,
      {
        replacements: { ...r, limit, offset: (page - 1) * limit },
        type: QueryTypes.SELECT,
      },
    );
    return { rows, total: Number(total) };
  }
}

const fullName = (first?: string | null, last?: string | null) =>
  [first, last]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(' ');
