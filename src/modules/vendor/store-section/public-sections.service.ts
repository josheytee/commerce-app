import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { QueryTypes, Sequelize } from 'sequelize';
import {
  SELLING_STORE_STATUS,
  vendorCanSell,
} from 'src/infrastructure/database/selling-vendor';
import { ProductService } from 'src/modules/storefront/products/products.service';
import {
  ProductSortField,
  SortOrder,
} from 'src/modules/storefront/products/dto';
import {
  PublicSectionQueryDto,
  PublicSectionsQueryDto,
  SECTION_SLUG,
} from './dto';
import { PUBLIC_PRODUCT, SECTION_ORDER } from './section-sql';

/**
 * A business's sections as customers see them: active, shown on the
 * storefront, in an open store, and (for the list) with at least one
 * product customers can see. Products follow the storefront's own rules
 * (GET /products?sectionId=).
 */
@Injectable()
export class PublicSectionsService {
  constructor(
    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly products: ProductService,
  ) {}

  /** The vendor page's collections: each section with its first products. */
  async list(vendorId: number, q: PublicSectionsQueryDto) {
    await this.assertSelling(vendorId);
    const rows = await this.find(vendorId, {
      store: q.store,
      nonEmpty: true,
      limit: q.limit ?? 12,
    });
    const preview = q.preview ?? 8;
    const items = await Promise.all(
      rows.map(async (s) => ({
        ...s,
        products: preview
          ? (
              await this.products.getProducts({
                sectionId: s.id,
                sortBy: ProductSortField.SECTION,
                sortOrder: SortOrder.ASC,
                limit: preview,
                page: 1,
              } as any)
            ).items
          : [],
      })),
    );
    return { items };
  }

  /** One section by its link. ?store= picks the store when two stores share the link. */
  async get(vendorId: number, slug: string, q: PublicSectionQueryDto) {
    if (!SECTION_SLUG.test(slug))
      throw new NotFoundException('Section not found');
    await this.assertSelling(vendorId);
    const [section] = await this.find(vendorId, {
      store: q.store,
      slug,
      limit: 1,
    });
    if (!section) throw new NotFoundException('Section not found');
    return section;
  }

  private async assertSelling(vendorId: number) {
    if (!(await vendorCanSell(vendorId)))
      throw new NotFoundException('Store not found');
  }

  private async find(
    vendorId: number,
    opts: { store?: string; slug?: string; nonEmpty?: boolean; limit: number },
  ) {
    const where = [
      `st."vendor_id" = :vendor`,
      `st."status" = '${SELLING_STORE_STATUS}'`,
      `st."deleted_at" IS NULL`,
      `s."deleted_at" IS NULL`,
      `s."is_active" = true`,
      `s."show_on_storefront" = true`,
    ];
    const replacements: Record<string, unknown> = {
      vendor: vendorId,
      limit: opts.limit,
    };
    if (opts.store) {
      if (/^\d+$/.test(opts.store)) {
        where.push(`st."id" = :store`);
        replacements.store = Number(opts.store);
      } else {
        where.push(`st."slug" = :store`);
        replacements.store = opts.store;
      }
    }
    if (opts.slug) {
      where.push(`s."slug" = :slug`);
      replacements.slug = opts.slug;
    }
    const count = `(SELECT COUNT(*)::int FROM "section_products" sp JOIN "products" p ON p."id" = sp."product_id"
                     WHERE sp."section_id" = s."id" AND ${PUBLIC_PRODUCT})`;
    if (opts.nonEmpty) where.push(`${count} > 0`);
    const rows = await this.sequelize.query<any>(
      `SELECT s."id", s."name", s."slug", s."description", s."cover", s."meta_title", s."meta_description",
              st."id" AS store_id, st."name" AS store_name, st."slug" AS store_slug,
              ${count} AS product_count,
              '/vendor/' || v."slug" || '/sections/' || s."slug" ||
                CASE WHEN EXISTS (
                  SELECT 1 FROM "sections" s2 JOIN "stores" st2 ON st2."id" = s2."store_id"
                   WHERE st2."vendor_id" = st."vendor_id" AND s2."slug" = s."slug" AND s2."id" <> s."id"
                     AND s2."deleted_at" IS NULL AND st2."deleted_at" IS NULL
                ) THEN '?store=' || st."slug" ELSE '' END AS path
         FROM "sections" s
         JOIN "stores" st ON st."id" = s."store_id"
         JOIN "vendors" v ON v."id" = st."vendor_id"
        WHERE ${where.join(' AND ')}
        ORDER BY st."id" ASC, ${SECTION_ORDER}
        LIMIT :limit`,
      { replacements, type: QueryTypes.SELECT },
    );
    return rows.map(({ store_id, store_name, store_slug, ...s }) => ({
      ...s,
      product_count: Number(s.product_count),
      store: { id: store_id, name: store_name, slug: store_slug },
    }));
  }
}
